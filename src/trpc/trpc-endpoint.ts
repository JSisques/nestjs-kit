import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';

import { currentExecutionContext, currentHandledMessage, type ILogger } from '@jsisques/ddd-kit/application';
import { ConsoleLogger } from '@jsisques/ddd-kit/infrastructure';
import { ErrorStatusRegistry } from '@jsisques/ddd-kit/transport';
import { Inject, StreamableFile, UnsupportedMediaTypeException, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost, ModuleRef } from '@nestjs/core';
import type { AnyTRPCRouter, TRPCError } from '@trpc/server';
import { resolveResponse } from '@trpc/server/http';

import { AuthGuard } from '../auth/auth.guard.js';
import { ContextModule } from '../context/context.module.js';
import { currentPrincipal, RequestMessage } from '../context/request-message.js';
import { ErrorStatuses } from '../http/error-statuses.js';
import { LOGGER } from '../logging/logger.token.js';
import { clientAddress } from '../shared/client-address.js';
import { findProvider } from '../shared/find-provider.js';
import { toClientError, unwrap } from './format-error.js';
import { OPTIONS, type ITrpcOptions } from './options.js';
import { ShuttingDownException, Subscriptions } from './subscriptions.js';
import { base, trpc, type ITrpcContext } from './trpc.js';

/** What Express and Fastify both give of a request. */
export interface ITrpcRequest {
  readonly method: string;
  /** The request of Node.js, in Fastify. */
  readonly raw?: IncomingMessage;
  readonly headers: IncomingHttpHeaders;
  readonly body?: unknown;
  readonly ip?: string;
  readonly originalUrl: string;
  /** The wildcard of the route, already decoded: an array in Express, `*` in Fastify. */
  readonly params: { readonly path?: readonly string[]; readonly '*'?: string };
}

// NestJS parses neither, and a form of another site can send the first one with the cookie.
const UNPARSED = new Set(['multipart/form-data', 'application/octet-stream']);

/** The requests whose `content-type` was taken from Fastify, which refuses an empty JSON body. */
export const emptyJsonRequests = new WeakSet<IncomingMessage>();

/** The type of a `Content-Type`, without its parameters. */
export const mediaType = (contentType: string | undefined): string | undefined => contentType?.split(';', 1)[0]?.trim().toLowerCase();

/** Serves the routers over the HTTP adapter of the application. */
export class TrpcEndpoint implements OnModuleInit {
  private router!: AnyTRPCRouter;
  private guard: AuthGuard | undefined;
  private errors!: ErrorStatusRegistry;
  private logger!: ILogger;

  constructor(
    @Inject(OPTIONS) private readonly options: ITrpcOptions,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(HttpAdapterHost) private readonly host: HttpAdapterHost,
    @Inject(Subscriptions) private readonly subscriptions: Subscriptions,
  ) {}

  onModuleInit(): void {
    if (!findProvider(this.moduleRef, ContextModule)) throw new Error('TrpcModule: import ContextModule in the root module.');
    this.guard = findProvider<AuthGuard>(this.moduleRef, AuthGuard);
    if (!this.guard && !this.options.allowAnonymous) {
      throw new Error('TrpcModule: import AuthModule, or set allowAnonymous to serve the procedures to anyone.');
    }
    this.errors = findProvider<ErrorStatuses>(this.moduleRef, ErrorStatuses)?.registry ?? new ErrorStatusRegistry();
    this.logger = findProvider<ILogger>(this.moduleRef, LOGGER) ?? new ConsoleLogger();
    const routers = Object.entries(this.options.routers).map(([key, type]) => [key, this.routerOf(key, type)] as const);
    this.router = trpc.router(Object.fromEntries(routers));
  }

  async handle(request: ITrpcRequest, response: unknown): Promise<void> {
    const { httpAdapter } = this.host;
    const contentType = mediaType(request.headers['content-type']);
    if (request.method === 'POST' && contentType && UNPARSED.has(contentType)) {
      throw new UnsupportedMediaTypeException(`Unsupported content-type "${contentType}"`);
    }

    const raw = (response as { raw?: ServerResponse }).raw ?? (response as ServerResponse);
    const abort = new AbortController();
    if (raw.destroyed) abort.abort();
    raw.once('close', () => abort.abort());

    // tRPC reports twice the error of a subscription that fails to open.
    const logged = new WeakSet<TRPCError>();
    const answer = await resolveResponse({
      req: this.toRequest(request, abort.signal),
      // tRPC decodes it.
      path: encodeURIComponent(request.params.path?.join('/') ?? request.params['*'] ?? ''),
      router: this.router,
      createContext: () => Promise.resolve(this.context(request, raw, () => abort.abort())),
      onError: ({ error, path }) => {
        if (!logged.has(error)) this.log(error, path, abort.signal);
        logged.add(error);
      },
      error: null,
      maxBatchSize: this.options.maxBatchSize,
    });

    for (const [name, value] of answer.headers) {
      // Node.js writes these two, and CORS has its own `Vary`.
      if (name === 'transfer-encoding' || name === 'connection') continue;
      if (name === 'vary') httpAdapter.appendHeader(response, 'Vary', value);
      else httpAdapter.setHeader(response, name, value);
    }
    // As a stream, through the adapter, which keeps the headers that Fastify holds, such as those of CORS.
    const body = answer.body && new StreamableFile(Readable.fromWeb(answer.body as NodeReadableStream));
    httpAdapter.reply(response, body ?? undefined, answer.status);
  }

  private routerOf(key: string, type: ITrpcOptions['routers'][string]): AnyTRPCRouter {
    const provider = findProvider<InstanceType<typeof type>>(this.moduleRef, type);
    if (!provider) throw new Error(`TrpcModule: no module provides ${type.name}.`);
    const { _def } = provider.router;
    if (Object.keys(_def.lazy).length > 0) {
      throw new Error(`TrpcModule: ${type.name} has a lazy router, whose procedures cannot be checked at startup.`);
    }
    // Compiles with another initTRPC, and would run without authentication. The types leave out `middlewares`.
    for (const [path, procedure] of Object.entries(_def.procedures as Record<string, { _def: { middlewares?: { _type?: string }[] } }>)) {
      const middlewares: readonly unknown[] = procedure._def.middlewares ?? [];
      if (!middlewares.includes(base._middlewares[0])) {
        throw new Error(`TrpcModule: build the procedure "${key}.${path}" with trpc of @jsisques/nestjs-kit/trpc: any other one runs without authentication.`);
      }
      if (procedure._def.middlewares?.some(({ _type }) => _type === 'errors')) {
        throw new Error(`TrpcModule: remove errors() from the procedure "${key}.${path}": it replaces the errors of the kit, which hide the internals.`);
      }
    }
    return provider.router;
  }

  private toRequest({ method, headers, body, originalUrl, raw }: ITrpcRequest, signal: AbortSignal): Request {
    const sent = new Headers();
    for (const [name, value] of Object.entries(headers)) {
      // HTTP/2 has pseudo-headers, which `Headers` rejects.
      if (!name.startsWith(':') && value !== undefined) sent.set(name, Array.isArray(value) ? value.join(', ') : value);
    }
    if (raw && emptyJsonRequests.has(raw)) sent.set('content-type', 'application/json');
    // Express gives `{}` for an empty body, which is no input.
    const hasBody = method === 'POST' && body !== undefined && headers['content-length'] !== '0';
    return new Request(`http://localhost${originalUrl}`, { method, headers: sent, signal, ...(hasBody ? { body: JSON.stringify(body) } : {}) });
  }

  private context(request: ITrpcRequest, response: ServerResponse, abort: () => void): ITrpcContext {
    const message = currentHandledMessage() as RequestMessage;
    const { guard } = this;
    let opened = false;
    return {
      kit: {
        errors: this.errors,
        authorize: guard && ((permissions) => guard.authorizeRequest(message, permissions)),
        openSubscription: () => {
          // A procedure built with `concat` runs the middleware of the kit twice.
          if (opened) return;
          opened = true;
          const principal = currentPrincipal();
          const client = principal ? ['user', principal.userId, principal.tenantId] : ['ip', clientAddress(request.ip ?? '')];
          this.subscriptions.open(JSON.stringify(client), response, abort);
        },
      },
    };
  }

  private log(error: TRPCError, path: string | undefined, signal: AbortSignal): void {
    const { code, status } = toClientError(error, this.errors).problem;
    if (status < 500) return;
    const cause = unwrap(error);
    // Neither is a failure: the call was cancelled, or the subscription refused on purpose.
    if (signal.aborted && cause instanceof Error && cause.name === 'AbortError') return;
    if (cause instanceof ShuttingDownException) return;
    const correlationId = currentExecutionContext()?.correlationId;
    this.logger.log('error', 'tRPC call failed', {
      error: cause,
      code,
      status,
      ...(path ? { path } : {}),
      ...(correlationId ? { correlationId } : {}),
    });
  }
}

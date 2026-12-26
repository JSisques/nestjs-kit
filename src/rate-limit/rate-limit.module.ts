import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';

import type { ILogger } from '@jsisques/ddd-kit/application';
import { ConsoleLogger } from '@jsisques/ddd-kit/infrastructure';
import { UnauthenticatedException } from '@jsisques/ddd-kit/transport';
import { HttpException, Inject, Module, UnauthorizedException, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryModule, DiscoveryService, HttpAdapterHost, MetadataScanner, ModuleRef, type AbstractHttpAdapter } from '@nestjs/core';

import { LOGGER } from '../logging/logger.token.js';
import { findProvider } from '../shared/find-provider.js';
import { addRateLimitToRouteConfig, RATE_LIMIT, type RateLimitRule } from '../shared/rate-limit.js';
import { clientAddress } from './client-address.js';
import { MemoryCounter, type ICount } from './memory-counter.js';
import { assertLimit, OPTIONS, type IRateLimitOptions, type IRateLimitRequest } from './options.js';
import { openRedisCounter } from './redis-counter.js';

// The parts of each adapter that are used here, so that neither library is imported.
interface IExpressRequest extends IRateLimitRequest {
  readonly method: string;
  readonly path: string;
}

interface IExpressLayer {
  match(path: string): boolean;
  readonly route?: {
    readonly path: unknown;
    readonly methods: Readonly<Record<string, boolean>>;
    readonly stack: readonly { readonly handle: object }[];
  };
}

interface IExpressInstance {
  readonly router: { readonly stack: readonly IExpressLayer[] };
}

interface IFastifyRequest {
  readonly raw: object;
  readonly routeOptions: { readonly url?: string; readonly config?: { readonly [RATE_LIMIT]?: RateLimitRule } };
}

type FastifyHook = (this: unknown, request: IFastifyRequest, reply: unknown, done: () => void) => unknown;
interface IFastifyAdapter {
  readonly onRequestHook?: FastifyHook;
  setOnRequestHook(hook: FastifyHook): void;
}

interface IMatchedRoute {
  readonly path?: string | undefined;
  readonly rule?: RateLimitRule | undefined;
}

interface ICounter {
  increment(key: string, windowMs: number): ICount | Promise<ICount>;
  /** Reads the count without adding to it. */
  read(key: string): ICount | Promise<ICount>;
  close?(): void;
}

/** Of a bounded size, and no personal data in Redis. */
const hash = (key: unknown): string => createHash('sha256').update(JSON.stringify(key)).digest('hex');

/** A route that is limited is never hidden by another one of the same path. */
function strictest(rules: readonly (RateLimitRule | undefined)[]): RateLimitRule | undefined {
  const [limited] = rules.filter((rule) => !!rule).sort((a, b) => a.limit / a.windowMs - b.limit / b.windowMs);
  return limited ?? (rules.length > 0 && rules.every((rule) => rule === false) ? false : undefined);
}

/** The route of Express that will answer the request. Several share a path when NestJS chooses by version or host. */
function expressRoute({ router }: IExpressInstance, { method, path }: IExpressRequest): IMatchedRoute {
  const name = method.toLowerCase();
  const rules: (RateLimitRule | undefined)[] = [];
  let matched: string | undefined;
  try {
    for (const layer of router.stack) {
      const { route } = layer;
      if (!route || (matched !== undefined && String(route.path) !== matched)) continue;
      const serves = route.methods['_all'] || route.methods[name] || (name === 'head' && route.methods['get']);
      if (!serves || !layer.match(path)) continue;
      // A middleware of a module is a route for Express too: only a handler of NestJS or of the kit answers.
      for (const { handle } of route.stack) {
        const rule = Reflect.getMetadata(RATE_LIMIT, handle) as RateLimitRule | undefined;
        if (rule === undefined && !Reflect.hasMetadata(PATH_METADATA, handle)) continue;
        matched = String(route.path);
        rules.push(rule);
      }
    }
  } catch {
    // A parameter that cannot be decoded: Express answers 400, and the request counts meanwhile.
  }
  return { path: matched, rule: strictest(rules) };
}

/** Finds the route that Fastify matched, which a middleware does not see: it only gets the request of Node.js. */
function fastifyRoutes(adapter: IFastifyAdapter): (request: object) => IMatchedRoute {
  const requests = new WeakMap<object, IFastifyRequest>();
  // The only hook before the middlewares: NestJS adds theirs before it creates the modules.
  const previous = adapter.onRequestHook;
  adapter.setOnRequestHook(function (request, reply, done) {
    requests.set(request.raw, request);
    return previous ? previous.call(this, request, reply, done) : done();
  });
  return (request) => {
    const { url, config } = requests.get(request)?.routeOptions ?? {};
    return { path: url, rule: config?.[RATE_LIMIT] };
  };
}

/**
 * Limits how many requests a client can send, over REST, GraphQL and MCP, before anything else runs.
 * Import `forRoot` once, in the root module.
 */
@Module({})
export class RateLimitModule implements OnApplicationShutdown {
  private static readonly limited = new WeakSet<HttpAdapterHost>();
  private counter: ICounter | undefined;

  constructor(
    @Inject(OPTIONS) private readonly options: IRateLimitOptions,
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(MetadataScanner) private readonly scanner: MetadataScanner,
    @Inject(HttpAdapterHost) host: HttpAdapterHost,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {
    host.init$.subscribe(() => {
      // An application context without HTTP emits too, with no adapter.
      const adapter = host.httpAdapter;
      if (!adapter) return;
      // CORS is in place when the application calls `init`. The body parser, the middlewares of the modules
      // and the routes are not.
      const init = adapter.init?.bind(adapter);
      adapter.init = async () => {
        // Each one would count every request.
        if (RateLimitModule.limited.has(host)) throw new Error('RateLimitModule: import forRoot once, in the root module.');
        RateLimitModule.limited.add(host);
        await this.limit(adapter);
        await init?.();
      };
    });
  }

  static forRoot(options: IRateLimitOptions): DynamicModule {
    assertLimit('RateLimitModule', options);
    // As in `MessagingModule`: a client of the application would keep its queue of commands.
    if (options.redis && 'duplicate' in options.redis) {
      throw new TypeError('RateLimitModule: redis must be the options of a Redis connection, not a client');
    }
    return { module: RateLimitModule, imports: [DiscoveryModule], providers: [{ provide: OPTIONS, useValue: options }] };
  }

  onApplicationShutdown(): void {
    this.counter?.close?.();
  }

  private async limit(adapter: AbstractHttpAdapter): Promise<void> {
    const { redis } = this.options;
    const logger = findProvider<ILogger>(this.moduleRef, LOGGER) ?? new ConsoleLogger();
    this.counter = redis ? await openRedisCounter(redis, logger) : new MemoryCounter();

    let routeOf: (request: IExpressRequest) => IMatchedRoute;
    if (adapter.getType() === 'fastify') {
      this.configureRoutes();
      routeOf = fastifyRoutes(adapter as unknown as IFastifyAdapter);
    } else {
      const express = adapter.getInstance<IExpressInstance>();
      routeOf = (request) => expressRoute(express, request);
    }
    // A middleware on both. Fastify gives it the request of Node.js, with the `ip` of its own.
    adapter.use((request: IExpressRequest, response: ServerResponse, next: (error?: unknown) => void) => {
      this.check(request, response, routeOf(request)).then(() => next(), next);
    });
  }

  // Not in the decorator, which `@RouteConfig` would overwrite when it is above it.
  private configureRoutes(): void {
    for (const { instance } of this.discovery.getControllers()) {
      if (!instance) continue;
      const controller = instance as Record<string, object>;
      for (const name of this.scanner.getAllMethodNames(Object.getPrototypeOf(controller) as object)) {
        addRateLimitToRouteConfig(controller[name]!);
      }
    }
  }

  private async check(request: IRateLimitRequest, response: ServerResponse, { path, rule }: IMatchedRoute): Promise<void> {
    if (rule === false) return;

    const { limit, windowMs } = rule ?? this.options;
    const address = ['ip', clientAddress(request.ip ?? '')];
    const { key, error } = await this.keyOf(request, response, hash(['invalid', address]));
    const { count, ttlMs } = await this.counter!.increment(hash([rule ? [path, rule.id] : null, key ? ['key', key] : address]), windowMs);
    if (count > limit) this.refuse(response, ttlMs);
    if (error) throw error;
  }

  private refuse(response: ServerResponse, ttlMs: number): never {
    response.setHeader('Retry-After', String(Math.max(1, Math.ceil(ttlMs / 1000))));
    // Left to the exception filters of the application, so `HttpErrorsModule` writes Problem Details.
    throw new HttpException('Too many requests', 429);
  }

  /** The key of the application. Without one, or with an `error`, the request counts by IP address. */
  private async keyOf(request: IRateLimitRequest, response: ServerResponse, invalid: string): Promise<{ key?: string | undefined; error?: Error }> {
    if (!this.options.key) return {};
    // Before the credential is verified: otherwise an address over the limit could try others until one is valid.
    const { count, ttlMs } = await this.counter!.read(invalid);
    if (count >= this.options.limit) this.refuse(response, ttlMs);

    try {
      return { key: await this.options.key(request, this.moduleRef) };
    } catch (error) {
      if (error instanceof UnauthenticatedException || error instanceof UnauthorizedException) {
        await this.counter!.increment(invalid, this.options.windowMs);
        return {};
      }
      return { error: error instanceof Error ? error : new Error(String(error)) };
    }
  }
}

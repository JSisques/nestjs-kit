import type { IncomingHttpHeaders } from 'node:http';

import { currentHandledMessage } from '@jsisques/ddd-kit/application';
import {
  ForbiddenException as PermissionDeniedException,
  UnauthenticatedException,
  type IAuthenticator,
  type IAuthorizer,
  type IPrincipal,
} from '@jsisques/ddd-kit/transport';
import {
  ForbiddenException,
  Inject,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
  type OnModuleInit,
} from '@nestjs/common';
import { HttpAdapterHost, ModuleRef, Reflector } from '@nestjs/core';

import { ContextModule } from '../context/context.module.js';
import { RequestMessage, setPrincipal } from '../context/request-message.js';
import { authenticate } from '../shared/authenticate.js';
import { bearerChallenge, bearerToken } from '../shared/bearer-token.js';
import { findProvider } from '../shared/find-provider.js';
import { AUTHORIZER, PERMISSIONS } from '../shared/permissions.js';
import { PUBLIC } from '../shared/public.decorator.js';
import { cookieValue } from './cookie-value.js';
import { OPTIONS, type IAuthOptions } from './options.js';

interface ICredential {
  readonly name: string;
  readonly cookie: string | undefined;
  readonly authenticator: IAuthenticator;
}

/** Lets a request through when it carries a valid credential and its user holds the permissions of the route, resolver or gRPC method. */
export class AuthGuard implements CanActivate, OnModuleInit {
  private credentials: readonly ICredential[] = [];
  private authorizer: IAuthorizer | undefined;
  // GraphQL runs the guard once per field, and tRPC once per call of a batch: all of them carry one credential.
  private readonly ofRequest = new WeakMap<RequestMessage, Promise<IPrincipal>>();

  constructor(
    @Inject(OPTIONS) private readonly options: IAuthOptions,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(HttpAdapterHost) private readonly host: HttpAdapterHost,
  ) {}

  onModuleInit(): void {
    if (!findProvider(this.moduleRef, ContextModule)) throw new Error('AuthModule: import ContextModule in the root module.');
    this.authorizer = findProvider<IAuthorizer>(this.moduleRef, AUTHORIZER);
    this.credentials = Object.entries(this.options.credentials).map(([name, { authenticator: token, cookie }]) => {
      const authenticator = findProvider<IAuthenticator>(this.moduleRef, token);
      if (!authenticator) throw new Error(`AuthModule: no module provides the authenticator of "${name}".`);
      return { name, cookie, authenticator };
    });
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getClass(), context.getHandler()];
    const permissions = this.reflector.getAllAndMerge<string[]>(PERMISSIONS, targets);
    if (permissions.length === 0 && this.reflector.getAllAndOverride<true | undefined>(PUBLIC, targets)) return true;

    await this.authorize(await this.principalOf(context), permissions);
    return true;
  }

  /** For a call outside the guard, such as a procedure of tRPC, in the request that `ContextModule` opened. */
  async authorizeRequest(request: RequestMessage, permissions: readonly string[]): Promise<void> {
    await this.authorize(await this.principalOnce(request), permissions);
  }

  private principalOf(context: ExecutionContext): Promise<IPrincipal> {
    const type = context.getType<string>();
    if (type === 'http') {
      const http = context.switchToHttp();
      return this.authenticate(http.getRequest<{ headers: IncomingHttpHeaders }>().headers, http.getResponse());
    }
    // Not the request in the context of GraphQL: the application builds it, and could keep that of another user.
    const request = currentHandledMessage();
    if (!['graphql', 'rpc'].includes(type) || !(request instanceof RequestMessage)) {
      throw new Error('AuthModule: only HTTP routes and GraphQL resolvers can be authenticated. Of a microservice, only the methods of connectGrpc.');
    }
    return this.principalOnce(request);
  }

  private principalOnce(request: RequestMessage): Promise<IPrincipal> {
    let principal = this.ofRequest.get(request);
    if (!principal) {
      principal = this.authenticate(request.headers);
      this.ofRequest.set(request, principal);
    }
    return principal;
  }

  // Without `response` it sends no challenge: GraphQL, tRPC and gRPC answer each field or call with its own error.
  private async authenticate(headers: IncomingHttpHeaders, response?: unknown): Promise<IPrincipal> {
    let cookieDecided = false;
    try {
      for (const { name, cookie, authenticator } of this.credentials) {
        const token = cookie === undefined ? bearerToken(headers.authorization) : cookieValue(headers.cookie, cookie);
        // An empty cookie is one that was cleared.
        if (!token) continue;
        cookieDecided = cookie !== undefined;
        const principal = await authenticate(authenticator, token);
        setPrincipal({ userId: principal.userId, tenantId: principal.tenantId, credential: name });
        return principal;
      }
      throw new UnauthenticatedException();
    } catch (error) {
      if (!(error instanceof UnauthenticatedException)) throw error;
      if (response !== undefined && this.credentials.some(({ cookie }) => cookie === undefined)) {
        // After a rejected cookie, the token was not tried: it may be valid.
        const challenge = bearerChallenge(cookieDecided ? undefined : headers.authorization);
        this.host.httpAdapter.setHeader(response, 'WWW-Authenticate', challenge);
      }
      // Of NestJS, which answers 401 without HttpErrorsModule too.
      throw new UnauthorizedException(error.message, { cause: error });
    }
  }

  private async authorize({ userId, tenantId }: IPrincipal, permissions: readonly string[]): Promise<void> {
    for (const permission of permissions) {
      if (!this.authorizer) throw new Error('AuthModule: provide an IAuthorizer under AUTHORIZER to use @RequirePermissions.');
      if (!(await this.authorizer.can(userId, tenantId, permission))) {
        throw new ForbiddenException(new PermissionDeniedException().message);
      }
    }
  }
}

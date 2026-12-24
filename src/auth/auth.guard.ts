import type { IncomingHttpHeaders } from 'node:http';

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
import { setPrincipal } from '../context/request-message.js';
import { authenticate } from '../shared/authenticate.js';
import { bearerChallenge, bearerToken } from '../shared/bearer-token.js';
import { findProvider } from '../shared/find-provider.js';
import { PERMISSIONS } from '../shared/permissions.js';
import { PUBLIC } from '../shared/public.decorator.js';
import { cookieValue } from './cookie-value.js';
import { OPTIONS, type IAuthOptions } from './options.js';
import { AUTHORIZER } from './tokens.js';

interface ICredential {
  readonly name: string;
  readonly cookie: string | undefined;
  readonly authenticator: IAuthenticator;
}

interface IRequest {
  readonly headers: IncomingHttpHeaders;
}

/** Lets a request through when it carries a valid credential and its user holds the permissions of the route or resolver. */
export class AuthGuard implements CanActivate, OnModuleInit {
  private credentials: readonly ICredential[] = [];
  private authorizer: IAuthorizer | undefined;
  // GraphQL runs the guard once per field, and all of them carry the credential of one request.
  private readonly ofGraphql = new WeakMap<object, Promise<IPrincipal>>();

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

  private principalOf(context: ExecutionContext): Promise<IPrincipal> {
    const type = context.getType<string>();
    if (type === 'http') {
      const http = context.switchToHttp();
      return this.authenticate(http.getRequest<IRequest>().headers, http.getResponse());
    }
    if (type !== 'graphql') throw new Error('AuthModule: only HTTP routes and GraphQL resolvers can be authenticated.');

    // The third argument of a resolver is the context of GraphQL, where @nestjs/graphql puts the request.
    const { req } = context.getArgByIndex<{ req: IRequest }>(2);
    let principal = this.ofGraphql.get(req);
    if (!principal) {
      principal = this.authenticate(req.headers);
      this.ofGraphql.set(req, principal);
    }
    return principal;
  }

  // Without `response` it sends no challenge: that of GraphQL is a 200, with the 401 of each field in its errors.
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

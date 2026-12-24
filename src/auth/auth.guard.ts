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
import { PUBLIC } from '../shared/public.decorator.js';
import { cookieValue } from './cookie-value.js';
import { PERMISSIONS } from './decorators.js';
import { OPTIONS, type IAuthOptions } from './options.js';
import { AUTHORIZER } from './tokens.js';

interface ICredential {
  readonly name: string;
  readonly cookie: string | undefined;
  readonly authenticator: IAuthenticator;
}

/** Lets a request through when it carries a valid credential and its user holds the permissions of the route. */
export class AuthGuard implements CanActivate, OnModuleInit {
  private credentials: readonly ICredential[] = [];
  private authorizer: IAuthorizer | undefined;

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
    if (context.getType() !== 'http') throw new Error('AuthModule: only HTTP routes can be authenticated.');

    const { headers } = context.switchToHttp().getRequest<{ headers: IncomingHttpHeaders }>();
    const principal = await this.authenticate(headers, context.switchToHttp().getResponse());
    await this.authorize(principal, permissions);
    return true;
  }

  private async authenticate(headers: IncomingHttpHeaders, response: unknown): Promise<IPrincipal> {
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
      if (this.credentials.some(({ cookie }) => cookie === undefined)) {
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

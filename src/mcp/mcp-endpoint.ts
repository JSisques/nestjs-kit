import type { IncomingHttpHeaders } from 'node:http';

import { currentExecutionContext, runWithMessage, type IExecutionContext } from '@jsisques/ddd-kit/application';
import {
  executionContextFromHeaders,
  toAuthContext,
  UnauthenticatedException,
  type IAuthenticator,
  type IPrincipal,
} from '@jsisques/ddd-kit/transport';
import { ForbiddenException, Inject, UnauthorizedException, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';

import { bearerToken } from '../shared/bearer-token.js';
import { findProvider } from '../shared/find-provider.js';
import { OPTIONS, type IMcpOptions } from './options.js';
import { AUTHENTICATOR } from './tokens.js';
import { ToolServer } from './tool-server.js';

/** Decides who a request runs as, before the MCP server reads it. */
export class McpEndpoint implements OnModuleInit {
  private authenticator: IAuthenticator | undefined;

  constructor(
    @Inject(OPTIONS) private readonly options: IMcpOptions,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(ToolServer) private readonly tools: ToolServer,
  ) {}

  onModuleInit(): void {
    this.authenticator = findProvider<IAuthenticator>(this.moduleRef, AUTHENTICATOR);
    if (!this.authenticator && !this.options.allowAnonymous) {
      throw new Error('McpModule: provide an IAuthenticator under AUTHENTICATOR, or set allowAnonymous to serve the tools to anyone.');
    }
  }

  async handle(headers: IncomingHttpHeaders, body: unknown, challenge: (value: string) => void): Promise<Response> {
    // Only browsers send it. The specification asks for this check, against DNS rebinding.
    if (headers.origin !== undefined && !this.options.allowedOrigins?.includes(headers.origin)) {
      throw new ForbiddenException('Origin not allowed');
    }

    const principal = await this.authenticate(headers.authorization, challenge);
    const { correlationId, causationId, userId, tenantId } = currentExecutionContext() ?? executionContextFromHeaders(headers);
    const context: IExecutionContext = { correlationId, causationId, userId, tenantId, ...(principal && toAuthContext(principal)) };
    return runWithMessage({ context, messageId: null }, () => this.tools.handle(headers, body));
  }

  private async authenticate(authorization: string | undefined, challenge: (value: string) => void): Promise<IPrincipal | undefined> {
    if (this.options.allowAnonymous && (authorization === undefined || !this.authenticator)) return undefined;

    const token = bearerToken(authorization);
    try {
      if (!this.authenticator || token === undefined) throw new UnauthenticatedException();
      const principal = (await this.authenticator.authenticate(token)) as Partial<IPrincipal> | null | undefined;
      // Breaks the contract, but it must not run as anonymous.
      if (!principal?.userId) throw new UnauthenticatedException();
      return principal as IPrincipal;
    } catch (error) {
      if (!(error instanceof UnauthenticatedException)) throw error;
      challenge(authorization === undefined ? 'Bearer' : 'Bearer error="invalid_token"');
      // Of NestJS, which answers 401 without HttpErrorsModule too.
      throw new UnauthorizedException(error.message, { cause: error });
    }
  }
}

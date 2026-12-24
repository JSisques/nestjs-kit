import type { IncomingHttpHeaders } from 'node:http';

import { Delete, Get, Inject, MethodNotAllowedException, Patch, Post, Put, Req, Res } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';

import { Public } from '../shared/public.decorator.js';
import { McpEndpoint } from './mcp-endpoint.js';

/** Streamable HTTP without sessions: each POST is answered on its own, by any instance of the application. */
// Public for the guard of `/auth`, whose credentials are not those of MCP: McpEndpoint authenticates each request.
@Public()
export abstract class BaseMcpController {
  constructor(
    @Inject(McpEndpoint) private readonly endpoint: McpEndpoint,
    @Inject(HttpAdapterHost) private readonly host: HttpAdapterHost,
  ) {}

  @Post()
  async post(@Req() request: { headers: IncomingHttpHeaders; body: unknown }, @Res() response: unknown): Promise<void> {
    const { httpAdapter } = this.host;
    const answer = await this.endpoint.handle(request.headers, request.body, (challenge) =>
      httpAdapter.setHeader(response, 'WWW-Authenticate', challenge),
    );
    const contentType = answer.headers.get('content-type');
    if (contentType) httpAdapter.setHeader(response, 'Content-Type', contentType);
    httpAdapter.reply(response, (await answer.text()) || undefined, answer.status);
  }

  // The specification asks for a 405 from a server that offers no stream (GET) and no session to end (DELETE).
  // PUT and PATCH answer the same for consistency.
  @Get()
  get(@Res() response: unknown): never {
    return this.reject(response);
  }

  @Delete()
  delete(@Res() response: unknown): never {
    return this.reject(response);
  }

  @Put()
  put(@Res() response: unknown): never {
    return this.reject(response);
  }

  @Patch()
  patch(@Res() response: unknown): never {
    return this.reject(response);
  }

  private reject(response: unknown): never {
    this.host.httpAdapter.setHeader(response, 'Allow', 'POST');
    throw new MethodNotAllowedException();
  }
}

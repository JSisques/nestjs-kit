import type { IncomingMessage, ServerResponse } from 'node:http';

import { runWithMessage } from '@jsisques/ddd-kit/application';
import { executionContextFromHeaders } from '@jsisques/ddd-kit/transport';
import { Inject, Module } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';

import { RequestMessage, runWithPrincipal } from './request-message.js';

// Express and Fastify both hand a middleware the Node request and response.
function openExecutionContext(req: IncomingMessage, res: ServerResponse, next: () => void): void {
  const { responseCorrelationId, correlationId, causationId, userId, tenantId } = executionContextFromHeaders(req.headers);
  res.setHeader('x-correlation-id', responseCorrelationId);
  const message = new RequestMessage({ correlationId, causationId, userId, tenantId }, req.headers);
  void runWithPrincipal(message, () => runWithMessage(message, next));
}

/** Opens the execution context of every request. Import it once, in the root module. */
@Module({})
export class ContextModule {
  constructor(@Inject(HttpAdapterHost) host: HttpAdapterHost) {
    // Not a module middleware: NestJS adds those after the body parser, so a request that the parser
    // rejects would have no context. `init$` emits as soon as the application has its adapter.
    host.init$.subscribe(() => {
      // It emits too in an application context without HTTP, which has no adapter.
      if (host.httpAdapter) host.httpAdapter.use(openExecutionContext);
    });
  }
}

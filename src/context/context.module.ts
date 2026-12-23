import type { IncomingMessage, ServerResponse } from 'node:http';

import { runWithMessage } from '@jsisques/ddd-kit/application';
import { executionContextFromHeaders } from '@jsisques/ddd-kit/transport';
import { Global, Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';

// Express and Fastify both hand a middleware the Node request and response.
function openExecutionContext(req: IncomingMessage, res: ServerResponse, next: () => void): void {
  const { responseCorrelationId, correlationId, causationId, userId, tenantId } = executionContextFromHeaders(req.headers);
  res.setHeader('x-correlation-id', responseCorrelationId);
  void runWithMessage({ context: { correlationId, causationId, userId, tenantId }, messageId: null }, next);
}

/** Opens the execution context of every request. Import it once, in the root module. */
// Global, so its middleware runs before the ones of the other modules, which then run inside the context.
@Global()
@Module({})
export class ContextModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(openExecutionContext).forRoutes('{*path}');
  }
}

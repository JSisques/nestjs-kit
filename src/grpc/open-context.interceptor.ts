import type { IncomingHttpHeaders } from 'node:http';

import { Metadata, ServerInterceptingCall, type ServerInterceptor } from '@grpc/grpc-js';
import { runWithMessage } from '@jsisques/ddd-kit/application';
import { executionContextFromHeaders } from '@jsisques/ddd-kit/transport';

import { RequestMessage, runWithPrincipal } from '../context/request-message.js';

const CORRELATION_ID = 'x-correlation-id';

/**
 * Runs each call in an execution context of its own, read from its metadata as from the headers of HTTP.
 * An interceptor of grpc-js and not of NestJS, which runs after the guards.
 */
export const openContext: ServerInterceptor = (_method, call) => {
  let correlationId = '';
  let answered = false;
  let run = (fn: () => void): void => fn();

  const identify = (metadata: Metadata): Metadata => {
    metadata.set(CORRELATION_ID, correlationId);
    return metadata;
  };

  return new ServerInterceptingCall(call, {
    start: (next) => {
      next({
        onReceiveMetadata: (metadata, next) => {
          const headers = metadata.getMap() as IncomingHttpHeaders;
          const { responseCorrelationId, ...context } = executionContextFromHeaders(headers);
          const { correlationId: id, causationId, userId, tenantId } = context;
          correlationId = responseCorrelationId;
          const message = new RequestMessage({ correlationId: id, causationId, userId, tenantId }, headers);
          run = (fn) => void runWithPrincipal(message, () => runWithMessage(message, fn));
          run(() => next(metadata));
        },
        // grpc-js starts a call of one request here, and not when its metadata arrives.
        onReceiveMessage: (message, next) => run(() => next(message)),
        onReceiveHalfClose: (next) => run(next),
      });
    },
    sendMetadata: (metadata, next) => {
      answered = true;
      next(identify(metadata));
    },
    // Without an answer before it, the status is the only thing sent. Metadata of its own would tell the client
    // that the call was answered, and gRPC clients only retry those that were not.
    sendStatus: (status, next) => {
      if (answered) return next(status);
      next({ ...status, metadata: identify(status.metadata?.clone() ?? new Metadata()) });
    },
  });
};

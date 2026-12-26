import type { IncomingHttpHeaders } from 'node:http';

import { Metadata, ServerInterceptingCall, status as GrpcStatus, type ServerInterceptor } from '@grpc/grpc-js';
import { runWithMessage } from '@jsisques/ddd-kit/application';
import { GRPC_STATUS_DETAILS_KEY, toGrpcError } from '@jsisques/ddd-kit/grpc';
import { ErrorStatusRegistry, executionContextFromHeaders } from '@jsisques/ddd-kit/transport';
import type { ModuleRef } from '@nestjs/core';

import { RequestMessage, runWithPrincipal } from '../context/request-message.js';
import { logFailure, UNEXPECTED } from './log-failure.js';

const CORRELATION_ID = 'x-correlation-id';

/**
 * Runs each call in an execution context of its own, read from its metadata as from the headers of HTTP.
 * An interceptor of grpc-js and not of NestJS, which runs after the guards.
 */
export const openContext = (moduleRef: ModuleRef): ServerInterceptor => (method, call) => {
  let correlationId = '';
  let answered = false;
  let failed = false;
  let run = (fn: () => void): void => fn();

  const identify = (metadata: Metadata): Metadata => {
    // Without one, grpc-js refused the call before reading its metadata.
    if (correlationId) metadata.set(CORRELATION_ID, correlationId);
    return metadata;
  };

  // Replaced, and not intercepted: grpc-js answers with it on its own too, such as when a response cannot be serialized.
  const sendStatus = call.sendStatus.bind(call);
  call.sendStatus = (sent) => {
    let status = sent;
    // The filter adds its details to every failure it sees. This one did not go through it: the answer was null or
    // could not be serialized, or a @GrpcStreamCall emitted the error.
    if (UNEXPECTED.has(sent.code ?? GrpcStatus.UNKNOWN) && !sent.metadata?.get(GRPC_STATUS_DETAILS_KEY).length) {
      if (!failed) run(() => logFailure(moduleRef, new Error(sent.details ?? ''), GrpcStatus.INTERNAL, method.path));
      failed = true;
      const { code, details } = toGrpcError(undefined, new ErrorStatusRegistry());
      status = { ...sent, code, details };
    }
    // Without an answer before it, the status is the only thing sent. Metadata of its own would tell the client
    // that the call was answered, and gRPC clients only retry those that were not.
    sendStatus(answered ? status : { ...status, metadata: identify(status.metadata?.clone() ?? new Metadata()) });
  };

  return new ServerInterceptingCall(call, {
    start: (next) => {
      next({
        onReceiveMetadata: (metadata, next) => {
          const headers = metadata.getMap() as IncomingHttpHeaders;
          // Only for browsers: a credential of /auth in a cookie is not one here.
          delete headers.cookie;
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
  });
};

import type { IncomingMessage, ServerResponse } from 'node:http';

import type { AbstractHttpAdapter } from '@nestjs/core';
import type { Meter } from '@opentelemetry/api';

// The parts of each adapter that are used here, so that neither library is imported.
interface IExpressRequest extends IncomingMessage {
  route?: { readonly path: unknown } | undefined;
}

interface IFastifyRequest {
  readonly method: string;
  readonly routeOptions: { readonly url?: string };
}

interface IFastifyReply {
  readonly raw: ServerResponse;
  readonly elapsedTime: number;
}

interface IFastifyInstance {
  addHook(name: 'onRequest' | 'onResponse', hook: (request: IFastifyRequest, reply: IFastifyReply, done: () => void) => void): void;
}

/** Records the duration of every request of the adapter, with the names of the OpenTelemetry conventions. */
export function recordHttpRequests(adapter: AbstractHttpAdapter, meter: Meter): void {
  const histogram = meter.createHistogram('http.server.request.duration', {
    unit: 's',
    advice: { explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10] },
  });
  const record = (seconds: number, method: string, response: ServerResponse, route: string | undefined) =>
    histogram.record(seconds, {
      'http.request.method': method,
      // A client that left before the answer got no status.
      ...(response.writableFinished ? { 'http.response.status_code': response.statusCode } : {}),
      ...(route === undefined ? {} : { 'http.route': route }),
    });

  if (adapter.getType() === 'fastify') {
    const fastify = adapter.getInstance<IFastifyInstance>();
    const recorded = new WeakSet<ServerResponse>();
    const recordOnce = (request: IFastifyRequest, reply: IFastifyReply) => {
      if (recorded.has(reply.raw)) return;
      recorded.add(reply.raw);
      record(reply.elapsedTime / 1000, request.method, reply.raw, request.routeOptions.url);
    };
    // `onResponse` does not run when the client leaves first, and `onRequest` does not run when an
    // earlier hook answers, as that of CORS does with a preflight: each request needs one of the two.
    fastify.addHook('onRequest', (request, reply, done) => {
      reply.raw.once('close', () => recordOnce(request, reply));
      done();
    });
    fastify.addHook('onResponse', (request, reply, done) => {
      recordOnce(request, reply);
      done();
    });
    return;
  }

  // Express keeps the route of a module middleware that passed the request on, and under a global prefix
  // NestJS answers 404 from a route of its own: neither is a route of the application.
  const setNotFoundHandler = adapter.setNotFoundHandler?.bind(adapter);
  if (setNotFoundHandler) {
    adapter.setNotFoundHandler = (handler: (...args: unknown[]) => unknown, ...rest: [prefix?: string]) =>
      setNotFoundHandler((request: IExpressRequest, response: unknown, next: unknown) => {
        request.route = undefined;
        return handler(request, response, next);
      }, ...rest);
  }

  adapter.use((request: IExpressRequest, response: ServerResponse, next: () => void) => {
    const start = performance.now();
    response.once('close', () => {
      // Only the template: `baseUrl` holds parts of the URL.
      const { route } = request;
      record((performance.now() - start) / 1000, request.method ?? '', response, route && String(route.path));
    });
    next();
  });
}

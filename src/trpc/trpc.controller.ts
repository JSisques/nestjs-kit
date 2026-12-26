import type { IncomingMessage } from 'node:http';

import { Controller, Get, Inject, Post, Req, Res } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants.js';

import { Public } from '../shared/public.decorator.js';
import { emptyJsonRequests, mediaType, TrpcEndpoint, type ITrpcRequest } from './trpc-endpoint.js';

/** A class per call: the path of a controller, and that of its routes, are in the metadata of each one. */
export function trpcController(path: string) {
  // Public for the guard of `/auth`: each procedure says whether it asks for a credential.
  @Public()
  @Controller(path)
  class TrpcController {
    constructor(@Inject(TrpcEndpoint) readonly endpoint: TrpcEndpoint) {}

    // A wildcard: Fastify limits a parameter to 100 characters, which the path of a batch exceeds.
    @Get('*path')
    get(@Req() request: ITrpcRequest, @Res() response: unknown): Promise<void> {
      return this.endpoint.handle(request, response);
    }

    @Post('*path')
    post(@Req() request: ITrpcRequest, @Res() response: unknown): Promise<void> {
      return this.endpoint.handle(request, response);
    }
  }
  return TrpcController;
}

// Of @nestjs/platform-fastify, which is not imported.
const FASTIFY_ROUTE_CONFIG = '__fastify_route_config__';
const TRPC_ROUTE = Symbol('TRPC_ROUTE');

interface IFastifyInstance {
  addHook(
    name: 'onRequest',
    hook: (request: { raw: IncomingMessage; routeOptions: { config?: { [TRPC_ROUTE]?: true } } }, reply: unknown, done: () => void) => void,
  ): void;
}

export function adaptToFastify(controller: ReturnType<typeof trpcController>, fastify: IFastifyInstance): void {
  const { get, post } = controller.prototype;
  // Fastify takes the wildcard only without a name, and Express only with one.
  for (const handler of [get, post]) Reflect.defineMetadata(PATH_METADATA, '*', handler);
  Reflect.defineMetadata(FASTIFY_ROUTE_CONFIG, { [TRPC_ROUTE]: true }, post);
  // The client of tRPC sends it for a mutation without input.
  fastify.addHook('onRequest', ({ raw, routeOptions }, _reply, done) => {
    const { headers } = raw;
    if (routeOptions.config?.[TRPC_ROUTE] && headers['content-length'] === '0' && mediaType(headers['content-type']) === 'application/json') {
      delete headers['content-type'];
      emptyJsonRequests.add(raw);
    }
    done();
  });
}

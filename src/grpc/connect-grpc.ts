import type { INestApplication, INestMicroservice } from '@nestjs/common';
import { ApplicationConfig, ModuleRef } from '@nestjs/core';

import { GrpcErrorsFilter } from './grpc-errors.filter.js';
import { KitGrpcServer } from './kit-grpc-server.js';
import { OpenStreamsInterceptor } from './open-streams.interceptor.js';
import type { IGrpcOptions } from './options.js';

/**
 * Serves the gRPC methods of the controllers of `app`, on a port of its own. Call it before `startAllMicroservices()`.
 * The global guards and pipes of the application apply. Its global filters and interceptors do not: add those that
 * know gRPC to the microservice that this returns.
 */
export function connectGrpc(app: INestApplication, { maxStreams, ...options }: IGrpcOptions): INestMicroservice {
  const server = new KitGrpcServer(app, options);
  const openStreams = maxStreams === undefined ? [] : [new OpenStreamsInterceptor(maxStreams, server.streamPaths)];
  const microservice = app.connectMicroservice({ strategy: server }, { deferInitialization: true });
  shareGuardsAndPipes(app.get(ApplicationConfig), microservice);
  microservice.useGlobalFilters(new GrpcErrorsFilter(app.get(ModuleRef)));
  microservice.useGlobalInterceptors(...openStreams);

  // Not the shutdown of NestJS, which closes a microservice after it has destroyed the modules that its calls use.
  const adapter = app.getHttpAdapter();
  const beforeClose = adapter.beforeClose?.bind(adapter);
  adapter.beforeClose = async () => {
    await Promise.all([beforeClose?.(), server.drain()]);
  };
  return microservice;
}

// `inheritAppConfig` of NestJS shares the filters and interceptors too, and has no half way. Without the guards, a
// method would be open that the application believes closed. Read on each use, so the order of the calls does not matter.
function shareGuardsAndPipes(shared: ApplicationConfig, microservice: INestMicroservice): void {
  const { applicationConfig: own } = microservice as unknown as { applicationConfig: ApplicationConfig };
  const guards = own.getGlobalGuards.bind(own);
  const pipes = own.getGlobalPipes.bind(own);
  const requestGuards = own.getGlobalRequestGuards.bind(own);
  const requestPipes = own.getGlobalRequestPipes.bind(own);
  own.getGlobalGuards = () => [...shared.getGlobalGuards(), ...guards()];
  own.getGlobalPipes = () => [...shared.getGlobalPipes(), ...pipes()];
  own.getGlobalRequestGuards = () => [...shared.getGlobalRequestGuards(), ...requestGuards()];
  own.getGlobalRequestPipes = () => [...shared.getGlobalRequestPipes(), ...requestPipes()];
}

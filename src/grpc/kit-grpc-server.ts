import { AsyncResource } from 'node:async_hooks';

import type { Server, ServerOptions } from '@grpc/grpc-js';
import type { PackageDefinition } from '@grpc/proto-loader';
import type { INestApplication } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ServerGrpc } from '@nestjs/microservices';

import { HealthModule } from '../health/health.module.js';
import { findProvider } from '../shared/find-provider.js';
import { GRPC_LIMITER, GRPC_RECORDER, type IGrpcLimiter, type RecordGrpcCall } from '../shared/grpc-calls.js';
import type { GrpcHealth } from './grpc-health.js';
import { openContext, type ICallModules } from './open-context.interceptor.js';
import type { IGrpcOptions } from './options.js';

interface ICall {
  emit(event: string, ...args: unknown[]): boolean;
}

// An application with two ports starts both at once, and NestJS would run the hooks of its modules twice.
const starting = new WeakMap<INestApplication, Promise<unknown>>();

// grpc-js has none. The rate limit counts a stream when it opens, not while it stays open.
const MAX_CONCURRENT_STREAMS = 100;

/** The gRPC transport of NestJS with the context, the health and the shutdown of the kit. */
export class KitGrpcServer extends ServerGrpc {
  /** The paths of the methods of the application that answer with a stream. */
  readonly streamPaths = new Set<string>();
  private readonly reflection: boolean;
  private readonly modules: ICallModules;
  private drained = false;
  private health: GrpcHealth | undefined;
  private reflect: ((definition: PackageDefinition, server: Server) => void) | undefined;

  constructor(
    private readonly app: INestApplication,
    { reflection = false, onLoadPackageDefinition, ...options }: IGrpcOptions,
  ) {
    const channelOptions = options.channelOptions as ServerOptions | undefined;
    const modules: ICallModules = {};
    // NestJS types the channel options only, but hands all of them to the server of grpc-js.
    const withContext: ServerOptions = {
      'grpc.max_concurrent_streams': MAX_CONCURRENT_STREAMS,
      ...channelOptions,
      interceptors: [openContext(app.get(ModuleRef), modules), ...(channelOptions?.interceptors ?? [])],
    };
    super({
      ...options,
      channelOptions: withContext as NonNullable<IGrpcOptions['channelOptions']>,
      gracefulShutdown: true,
      onLoadPackageDefinition: (definition: PackageDefinition, server: Server) => {
        this.health?.addToServer(server, servicesOf(definition));
        this.reflect?.(definition, server);
        onLoadPackageDefinition?.(definition, server);
      },
    });
    this.reflection = reflection;
    this.modules = modules;
  }

  override async listen(callback: (err?: unknown, ...optionalParams: unknown[]) => void): Promise<void> {
    try {
      // startAllMicroservices() goes before listen(), and the port must not open before the modules have started.
      if (!starting.has(this.app)) starting.set(this.app, this.app.init());
      await starting.get(this.app);
      if (this.drained) throw new Error('The application was closed while it started.');
      const moduleRef = this.app.get(ModuleRef);
      this.modules.limiter = findProvider<IGrpcLimiter>(moduleRef, GRPC_LIMITER);
      this.modules.record = findProvider<RecordGrpcCall>(moduleRef, GRPC_RECORDER);
      await this.loadOptionalServices();
    } catch (error) {
      callback(error);
      return;
    }
    await super.listen(callback);
  }

  override createServiceMethod(...args: Parameters<ServerGrpc['createServiceMethod']>): ReturnType<ServerGrpc['createServiceMethod']> {
    const { path, responseStream } = args[1] as { path: string; responseStream: boolean };
    if (responseStream) this.streamPaths.add(path);
    const serviceMethod = super.createServiceMethod(...args);
    return (call: ICall, callback: unknown) => {
      // A paused call emits what it holds where it is resumed, which can be outside of it: a @GrpcStreamCall can pipe
      // it into a stream that other calls use.
      call.emit = AsyncResource.bind(call.emit.bind(call));
      return serviceMethod(call, callback) as unknown;
    };
  }

  /** Waits for the calls in progress, up to `gracePeriod`. */
  async drain(): Promise<void> {
    this.drained = true;
    this.health?.close();
    await this.close();
  }

  // Loaded here, so that an application installs only those it uses.
  private async loadOptionalServices(): Promise<void> {
    // Not app.get(), which ends the process when there is no provider: NestFactory does it for any error of the application.
    const health = findProvider<HealthModule>(this.app.get(ModuleRef), HealthModule);
    if (health) {
      const [{ GrpcHealth }, { service }] = await Promise.all([import('./grpc-health.js'), import('grpc-health-check')]);
      this.health = new GrpcHealth(health, service);
    }
    if (this.reflection) {
      const { ReflectionService } = await import('@grpc/reflection');
      this.reflect = (definition, server) => new ReflectionService(definition).addToServer(server);
    }
  }
}

// A message or an enum has a format, and a service is a map of its methods.
const servicesOf = (definition: PackageDefinition): string[] =>
  Object.entries(definition).flatMap(([name, { format }]) => (format === undefined ? [name] : []));

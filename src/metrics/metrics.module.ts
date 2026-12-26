import { createHash, timingSafeEqual } from 'node:crypto';

import type { ILogger } from '@jsisques/ddd-kit/application';
import { ConsoleLogger } from '@jsisques/ddd-kit/infrastructure';
import { Inject, Module, type DynamicModule, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost, ModuleRef } from '@nestjs/core';

import { METRICS } from '../cqrs/tokens.js';
import { LOGGER } from '../logging/logger.token.js';
import { bearerToken } from '../shared/bearer-token.js';
import { findProvider } from '../shared/find-provider.js';
import { GRPC_RECORDER } from '../shared/grpc-calls.js';
import { skipRateLimit } from '../shared/rate-limit.js';
import { toRoute } from '../shared/to-route.js';
import { grpcCallRecorder } from './grpc-metrics.js';
import { recordHttpRequests } from './http-metrics.js';
import { OpenTelemetryMetrics } from './open-telemetry-metrics.js';
import { OPTIONS, type IMetricsOptions } from './options.js';
import { observeProcess } from './process-metrics.js';

// timingSafeEqual needs both sides of one length.
const hash = (token: string): Buffer => createHash('sha256').update(token).digest();

/** Provides `METRICS` to the whole application, serves what it records to Prometheus and sends it to the `readers`. Import `forRoot` once, in the root module. */
@Module({})
export class MetricsModule implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(OPTIONS) private readonly options: IMetricsOptions,
    @Inject(METRICS) private readonly metrics: OpenTelemetryMetrics,
    @Inject(HttpAdapterHost) private readonly host: HttpAdapterHost,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {
    if (options.process !== false) observeProcess(metrics.meter);

    // As in `ContextModule`: before the body parser and the routes, so what they reject is recorded too.
    if (options.http === false) return;
    host.init$.subscribe(() => {
      // An application context emits too, with no adapter.
      if (host.httpAdapter) recordHttpRequests(host.httpAdapter, metrics.meter);
    });
  }

  static forRoot(options: IMetricsOptions): DynamicModule {
    return {
      module: MetricsModule,
      global: true,
      providers: [
        { provide: OPTIONS, useValue: options },
        { provide: METRICS, useFactory: () => new OpenTelemetryMetrics(options.readers) },
        { provide: GRPC_RECORDER, inject: [METRICS], useFactory: ({ meter }: OpenTelemetryMetrics) => grpcCallRecorder(meter) },
      ],
      exports: [METRICS],
    };
  }

  // Not later: after the init hooks NestJS adds its not-found handler, and Express never gets past it.
  onModuleInit(): void {
    const { token, allowAnonymous, path = '/metrics' } = this.options;
    const served = Boolean(token) || allowAnonymous;
    if (!served && !this.options.readers?.length) {
      throw new Error('MetricsModule: set a token or readers, or set allowAnonymous to serve the metrics to anyone.');
    }
    // Such as the final line break of a secret file: every scrape would answer 401.
    if (token && /\s/.test(token)) throw new Error('MetricsModule: the token cannot contain whitespace.');

    // An application context without HTTP has no adapter. Without a token there may be readers only: no route.
    const adapter = this.host.httpAdapter;
    if (!adapter || !served) return;

    const expected = token ? hash(token) : undefined;

    // A route of the adapter, as the probes of /health: Prometheus has no user for the guards of the application.
    adapter.get(
      toRoute(path),
      skipRateLimit(async (request: { headers: { authorization?: string } }, response: unknown) => {
        const { authorization } = request.headers;
        if (expected && !timingSafeEqual(hash(bearerToken(authorization) ?? ''), expected)) {
          adapter.setHeader(response, 'WWW-Authenticate', authorization === undefined ? 'Bearer' : 'Bearer error="invalid_token"');
          return adapter.reply(response, undefined, 401);
        }
        const body = await this.metrics.serialize();
        adapter.setHeader(response, 'Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
        return adapter.reply(response, body, 200);
      }),
    );
  }

  // After the server has closed, so the last requests are sent too.
  async onApplicationShutdown(): Promise<void> {
    try {
      await this.metrics.shutdown();
    } catch (error) {
      const logger = findProvider<ILogger>(this.moduleRef, LOGGER) ?? new ConsoleLogger();
      logger.log('warn', 'Metric readers could not be shut down', { error });
    }
  }
}

import { createHash, timingSafeEqual } from 'node:crypto';

import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';

import { METRICS } from '../cqrs/tokens.js';
import { bearerToken } from '../shared/bearer-token.js';
import { toRoute } from '../shared/to-route.js';
import { recordHttpRequests } from './http-metrics.js';
import { OpenTelemetryMetrics } from './open-telemetry-metrics.js';
import { OPTIONS, type IMetricsOptions } from './options.js';
import { observeProcess } from './process-metrics.js';

// timingSafeEqual needs both sides of one length.
const hash = (token: string): Buffer => createHash('sha256').update(token).digest();

/** Provides `METRICS` to the whole application and serves what it records to Prometheus. Import `forRoot` once, in the root module. */
@Module({})
export class MetricsModule implements OnModuleInit {
  constructor(
    @Inject(OPTIONS) private readonly options: IMetricsOptions,
    @Inject(METRICS) private readonly metrics: OpenTelemetryMetrics,
    @Inject(HttpAdapterHost) private readonly host: HttpAdapterHost,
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
        { provide: METRICS, useFactory: () => new OpenTelemetryMetrics() },
      ],
      exports: [METRICS],
    };
  }

  // Not later: after the init hooks NestJS adds its not-found handler, and Express never gets past it.
  onModuleInit(): void {
    const { token, allowAnonymous, path = '/metrics' } = this.options;
    if (!token && !allowAnonymous) {
      throw new Error('MetricsModule: set a token, or set allowAnonymous to serve the metrics to anyone.');
    }
    // Such as the final line break of a secret file: every scrape would answer 401.
    if (token && /\s/.test(token)) throw new Error('MetricsModule: the token cannot contain whitespace.');

    // An application context without HTTP has no adapter.
    const adapter = this.host.httpAdapter;
    if (!adapter) return;

    const expected = token ? hash(token) : undefined;

    // A route of the adapter, as the probes of /health: Prometheus has no user for the guards of the application.
    adapter.get(toRoute(path), async (request: { headers: { authorization?: string } }, response: unknown) => {
      const { authorization } = request.headers;
      if (expected && !timingSafeEqual(hash(bearerToken(authorization) ?? ''), expected)) {
        adapter.setHeader(response, 'WWW-Authenticate', authorization === undefined ? 'Bearer' : 'Bearer error="invalid_token"');
        return adapter.reply(response, undefined, 401);
      }
      const body = await this.metrics.serialize();
      adapter.setHeader(response, 'Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
      return adapter.reply(response, body, 200);
    });
  }
}

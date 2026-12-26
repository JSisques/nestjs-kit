import { HealthAggregator, type IHealthIndicator, type IHealthReport, type ILogger } from '@jsisques/ddd-kit/application';
import { ConsoleLogger } from '@jsisques/ddd-kit/infrastructure';
import { toLivenessResponse, toReadinessResponse } from '@jsisques/ddd-kit/transport';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, HttpAdapterHost, ModuleRef } from '@nestjs/core';

import { LOGGER } from '../logging/logger.token.js';
import { assertSingleton } from '../shared/assert-singleton.js';
import { findProvider } from '../shared/find-provider.js';
import { skipRateLimit } from '../shared/rate-limit.js';
import { toRoute } from '../shared/to-route.js';
import { HEALTH_INDICATOR } from './health-indicator.decorator.js';
import { OPTIONS, type IHealthOptions } from './options.js';

/** Serves liveness and readiness from the health indicators of the application. Import `forRoot` once, in the root module. */
@Module({})
export class HealthModule implements OnModuleInit {
  private closing = false;
  private checkInProgress: Promise<IHealthReport> | undefined;
  private aggregator: HealthAggregator | undefined;

  constructor(
    @Inject(OPTIONS) private readonly options: IHealthOptions,
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(HttpAdapterHost) private readonly host: HttpAdapterHost,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {}

  static forRoot(options: IHealthOptions = {}): DynamicModule {
    return { module: HealthModule, imports: [DiscoveryModule], providers: [{ provide: OPTIONS, useValue: options }] };
  }

  // Not later: after the init hooks NestJS adds its not-found handler, and Express never gets past it.
  onModuleInit(): void {
    this.aggregator = new HealthAggregator(this.findIndicators(), this.options);
    // An application context without HTTP has no adapter.
    const adapter = this.host.httpAdapter;
    if (!adapter) return;

    // Not a shutdown hook: NestJS destroys other modules before this one. It calls beforeClose first of all.
    const beforeClose = adapter.beforeClose?.bind(adapter);
    adapter.beforeClose = () => {
      this.closing = true;
      return beforeClose?.();
    };

    // Routes of the adapter, so the prefix, versioning, guards, interceptors and pipes of the application do not apply.
    const { livePath = '/health/live', readyPath = '/health/ready' } = this.options;
    adapter.get(
      toRoute(livePath),
      skipRateLimit((_request: unknown, response: unknown) => {
        const { status, body } = toLivenessResponse({ status: 'healthy', indicators: {} });
        return adapter.reply(response, body, status);
      }),
    );
    adapter.get(
      toRoute(readyPath),
      skipRateLimit(async (_request: unknown, response: unknown) => {
        const { status, body } = toReadinessResponse(await this.checkReadiness());
        return adapter.reply(response, body, status);
      }),
    );
  }

  /** @internal The report of the readiness probe, which `/grpc` serves too. */
  async checkReadiness(): Promise<IHealthReport> {
    // The dependencies are closing, or have not started, so asking them says nothing.
    if (this.closing || !this.aggregator) return { status: 'unhealthy', indicators: {} };

    // Shared until the report is ready, not until each indicator ends: one that never does would keep the instance out of service.
    this.checkInProgress ??= this.runCheck(this.aggregator).finally(() => {
      this.checkInProgress = undefined;
    });
    return this.checkInProgress;
  }

  private findIndicators(): IHealthIndicator[] {
    const indicators = new Set<IHealthIndicator>();

    for (const wrapper of this.discovery.getProviders()) {
      const instance = wrapper.instance as IHealthIndicator | null | undefined;
      if (typeof instance !== 'object' || instance === null || indicators.has(instance)) continue;
      const type: unknown = instance.constructor;
      if (typeof type !== 'function' || !Reflect.getMetadata(HEALTH_INDICATOR, type)) continue;

      assertSingleton(wrapper, type.name, 'a health indicator', 'Health indicators must be singletons.');
      indicators.add(instance);
    }
    return [...indicators];
  }

  // Without details, which can hold hosts: they go to the log only.
  private async runCheck(aggregator: HealthAggregator): Promise<IHealthReport> {
    const report = await aggregator.check();
    const indicators = Object.entries(report.indicators).map(([name, { status, details }]) => {
      if (status === 'unhealthy') {
        const logger = findProvider<ILogger>(this.moduleRef, LOGGER) ?? new ConsoleLogger();
        logger.log('warn', 'Health check failed', { indicator: name, details, error: report.errors?.[name] });
      }
      return [name, { status }] as const;
    });
    return { status: report.status, indicators: Object.fromEntries(indicators) };
  }
}

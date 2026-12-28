import type { ILogger } from '@jsisques/ddd-kit/application';
import { ConsoleLogger } from '@jsisques/ddd-kit/infrastructure';
import { Inject, Module, type DynamicModule, type OnApplicationShutdown, type Provider } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, ModuleRef } from '@nestjs/core';

import { LOGGER } from '../logging/logger.token.js';
import { findProvider } from '../shared/find-provider.js';
import type { IJobsBackend } from './backend.js';
import { JobPublisher } from './job-publisher.js';
import { JobRunner } from './job-runner.js';
import { isBackend, OPTIONS, resolveOptions, type IJobsAsyncOptions, type IJobsOptions, type IResolvedJobsOptions } from './options.js';
import { queueJobOf } from './queue-job.decorator.js';
import { SchedulesHealthIndicator } from './schedules.health-indicator.js';
import { BACKEND, JOB_PUBLISHER } from './tokens.js';

/** Finds the logger when it writes, because the module that provides it may start later. */
const toLogger = (moduleRef: ModuleRef): ILogger => ({
  log: (level, message, fields) => (findProvider<ILogger>(moduleRef, LOGGER) ?? new ConsoleLogger()).log(level, message, fields),
});

/**
 * Runs the jobs of the application and enqueues the ones of any other, with the backend that it chooses. Import
 * `forRoot` once, in the root module, and call `app.enableShutdownHooks()`.
 */
@Module({})
export class JobsModule implements OnApplicationShutdown {
  constructor(@Inject(BACKEND) private readonly backend: Pick<IJobsBackend, 'close'>) {}

  static forRoot(options: IJobsOptions): DynamicModule {
    return JobsModule.build({ provide: OPTIONS, useValue: resolveOptions(options) });
  }

  static forRootAsync({ imports = [], inject = [], useFactory }: IJobsAsyncOptions): DynamicModule {
    const resolve = async (...args: Parameters<typeof useFactory>) => resolveOptions(await useFactory(...args));
    const { imports: own = [], ...module } = JobsModule.build({ provide: OPTIONS, inject, useFactory: resolve });
    return { ...module, imports: [...own, ...imports] };
  }

  // After the server has closed, so no request is left without it.
  onApplicationShutdown(): void {
    this.backend.close();
  }

  private static build(options: Provider): DynamicModule {
    return {
      module: JobsModule,
      global: true,
      imports: [DiscoveryModule],
      providers: [
        options,
        {
          provide: BACKEND,
          inject: [OPTIONS, ModuleRef],
          useFactory: async ({ backend, prefix }: IResolvedJobsOptions, moduleRef: ModuleRef): Promise<IJobsBackend> => {
            if (isBackend(backend)) return backend;
            // Only here: an application needs only the libraries of the backend that it chooses.
            if (backend.type === 'postgres') {
              const { PostgresJobsBackend } = await import('./bullmq/postgres-backend.js');
              return new PostgresJobsBackend(backend, prefix, toLogger(moduleRef));
            }
            const { RedisJobsBackend } = await import('./bullmq/redis-backend.js');
            return new RedisJobsBackend(backend, toLogger(moduleRef));
          },
        },
        {
          provide: JOB_PUBLISHER,
          inject: [BACKEND, OPTIONS],
          useFactory: (backend: IJobsBackend, resolved: IResolvedJobsOptions) => new JobPublisher(backend, resolved),
        },
        {
          // Null when no schedule is watched, so `/health` does not find it.
          provide: SchedulesHealthIndicator,
          inject: [BACKEND, DiscoveryService, OPTIONS],
          useFactory: (backend: IJobsBackend, discovery: DiscoveryService, { prefix }: IResolvedJobsOptions) => {
            const watched = new Map<string, number>();
            for (const wrapper of discovery.getProviders()) {
              // A factory may not have its instance yet: `JobRunner` refuses it.
              if (wrapper.inject) continue;
              const job = queueJobOf(wrapper);
              if (job?.schedule?.maxSilenceMs !== undefined) watched.set(job.queue, job.schedule.maxSilenceMs);
            }
            return watched.size > 0 ? new SchedulesHealthIndicator(backend, prefix, watched) : null;
          },
        },
        {
          provide: JobRunner,
          inject: [BACKEND, DiscoveryService, SchedulesHealthIndicator, OPTIONS, ModuleRef],
          useFactory: (
            backend: IJobsBackend,
            discovery: DiscoveryService,
            schedules: SchedulesHealthIndicator | null,
            { prefix, retry, keep, shutdownTimeoutMs }: IResolvedJobsOptions,
            moduleRef: ModuleRef,
          ) => new JobRunner(backend, discovery, schedules, { prefix, retry, keep, shutdownTimeoutMs, logger: toLogger(moduleRef) }),
        },
      ],
      exports: [JOB_PUBLISHER, BACKEND],
    };
  }
}

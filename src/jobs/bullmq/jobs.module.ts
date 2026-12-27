import type { ILogger } from '@jsisques/ddd-kit/application';
import { ConsoleLogger } from '@jsisques/ddd-kit/infrastructure';
import { Inject, Module, type DynamicModule, type OnApplicationShutdown, type Provider } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, ModuleRef } from '@nestjs/core';
import type { Redis } from 'ioredis';

import { LOGGER } from '../../logging/logger.token.js';
import { findProvider } from '../../shared/find-provider.js';
import { queueJobOf } from '../queue-job.decorator.js';
import { JOB_PUBLISHER } from '../tokens.js';
import { JobPublisher } from './job-publisher.js';
import { JobRunner } from './job-runner.js';
import { OPTIONS, resolveOptions, type IJobsAsyncOptions, type IJobsOptions, type IResolvedJobsOptions } from './options.js';
import { openRedis } from './redis.js';
import { SchedulesHealthIndicator } from './schedules.health-indicator.js';
import { REDIS } from './tokens.js';

/** The time that Redis has to answer who cannot wait: a publisher or a health check. */
const ANSWER_TIMEOUT_MS = 2_000;

/** Finds the logger when it writes, because the module that provides it may start later. */
const toLogger = (moduleRef: ModuleRef): ILogger => ({
  log: (level, message, fields) => (findProvider<ILogger>(moduleRef, LOGGER) ?? new ConsoleLogger()).log(level, message, fields),
});

/**
 * Runs the jobs of the application and enqueues the ones of any other, over BullMQ. Import `forRoot` once,
 * in the root module, and call `app.enableShutdownHooks()`.
 */
@Module({})
export class JobsModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS) private readonly client: Pick<Redis, 'disconnect'>) {}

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
    this.client.disconnect();
  }

  private static build(options: Provider): DynamicModule {
    return {
      module: JobsModule,
      global: true,
      imports: [DiscoveryModule],
      providers: [
        options,
        {
          provide: REDIS,
          inject: [OPTIONS, ModuleRef],
          useFactory: ({ connection }: IResolvedJobsOptions, moduleRef: ModuleRef): Redis =>
            openRedis(
              connection,
              {
                enableOfflineQueue: false,
                autoResendUnfulfilledCommands: false,
                commandTimeout: ANSWER_TIMEOUT_MS,
                // ioredis keeps each command that timed out for as long as the connection is open.
                socketTimeout: ANSWER_TIMEOUT_MS,
              },
              toLogger(moduleRef),
            ).client,
        },
        {
          provide: JOB_PUBLISHER,
          inject: [REDIS, OPTIONS],
          useFactory: (client: Redis, resolved: IResolvedJobsOptions) => new JobPublisher(client, resolved),
        },
        {
          // Null when no schedule is watched, so `/health` does not find it.
          provide: SchedulesHealthIndicator,
          inject: [REDIS, OPTIONS, DiscoveryService],
          useFactory: (client: Redis, { prefix }: IResolvedJobsOptions, discovery: DiscoveryService) => {
            const watched = new Map<string, number>();
            for (const wrapper of discovery.getProviders()) {
              const job = queueJobOf(wrapper);
              if (job?.schedule?.maxSilenceMs !== undefined) watched.set(job.queue, job.schedule.maxSilenceMs);
            }
            return watched.size > 0 ? new SchedulesHealthIndicator(client, prefix, watched) : null;
          },
        },
        {
          provide: JobRunner,
          inject: [OPTIONS, DiscoveryService, SchedulesHealthIndicator, ModuleRef],
          useFactory: (
            resolved: IResolvedJobsOptions,
            discovery: DiscoveryService,
            schedules: SchedulesHealthIndicator | null,
            moduleRef: ModuleRef,
          ) => new JobRunner(resolved, discovery, schedules, toLogger(moduleRef)),
        },
      ],
      exports: [JOB_PUBLISHER, REDIS],
    };
  }
}

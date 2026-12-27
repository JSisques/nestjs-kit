import type { FactoryProvider, ModuleMetadata } from '@nestjs/common';
import type { RedisOptions } from 'bullmq';

import type { IJobRetry } from './queue-job-publisher.js';

/** BullMQ on Redis. It takes the options of the connection, such as `url`, and not a client: the module opens and closes its connections. */
export type RedisJobsBackendOptions = RedisOptions & { readonly type: 'redis' };

export interface IJobsOptions {
  /** What runs the jobs. The application installs only the libraries of the one that it chooses. */
  readonly backend: RedisJobsBackendOptions;
  /** The namespace of the queues of this application. */
  readonly prefix: string;
  /** 3 attempts, from 1 second and doubling, by default. */
  readonly retry?: IJobRetry;
  /** The finished jobs that each queue keeps: 100 completed and 1000 failed by default. */
  readonly keep?: { readonly completed?: number; readonly failed?: number };
  /** How long the shutdown waits for the backend once the running jobs have finished. 5000 by default. */
  readonly shutdownTimeoutMs?: number;
}

export type IJobsAsyncOptions = Pick<ModuleMetadata, 'imports'> &
  Pick<FactoryProvider<IJobsOptions | Promise<IJobsOptions>>, 'inject' | 'useFactory'>;

/** The options with their defaults. */
export interface IResolvedJobsOptions {
  readonly backend: RedisJobsBackendOptions;
  readonly prefix: string;
  readonly retry: IJobRetry;
  readonly keep: { readonly completed: number; readonly failed: number };
  readonly shutdownTimeoutMs: number;
}

export const OPTIONS = Symbol('JOBS_OPTIONS');

const isRedisUrl = (url: string): boolean => URL.canParse(url) && ['redis:', 'rediss:'].includes(new URL(url).protocol);

function assertRedis(backend: RedisJobsBackendOptions): void {
  // A client of the application could not be closed here when Redis is down.
  if ('duplicate' in backend) throw new TypeError('JobsModule: backend must have the options of a Redis connection, not a client');
  // ioredis takes any other text as the path of a socket, and writes it whole in its errors.
  if (backend.url !== undefined && !isRedisUrl(backend.url)) {
    throw new TypeError('JobsModule: backend.url must be a redis:// or rediss:// URL');
  }
  if ('keyPrefix' in backend && backend.keyPrefix) {
    throw new TypeError('JobsModule: backend.keyPrefix does not work with BullMQ, use prefix');
  }
}

/** Checks the options and fills their defaults. */
export function resolveOptions({ backend, prefix, retry, keep, shutdownTimeoutMs = 5_000 }: IJobsOptions): IResolvedJobsOptions {
  // The type can come from an environment variable.
  if (backend.type !== 'redis') throw new TypeError('JobsModule: backend.type must be "redis"');
  assertRedis(backend);
  if (!prefix) throw new TypeError('JobsModule: prefix must not be empty');
  if (retry && !(Number.isInteger(retry.attempts) && retry.attempts > 0)) {
    throw new TypeError('JobsModule: retry.attempts must be an integer > 0');
  }
  if (!(Number.isFinite(shutdownTimeoutMs) && shutdownTimeoutMs >= 0)) {
    throw new TypeError('JobsModule: shutdownTimeoutMs must be a finite number >= 0');
  }
  return {
    backend,
    prefix,
    retry: retry ?? { attempts: 3, backoff: { type: 'exponential', delay: 1_000 } },
    keep: { completed: keep?.completed ?? 100, failed: keep?.failed ?? 1_000 },
    shutdownTimeoutMs,
  };
}

import type { FactoryProvider, ModuleMetadata } from '@nestjs/common';
import type { RedisOptions } from 'bullmq';

/** How a failed job is tried again. */
export interface IJobRetry {
  /** The runs of a job, with the first one. */
  readonly attempts: number;
  /** The wait before each retry, in milliseconds. */
  readonly backoff: { readonly type: 'exponential' | 'fixed'; readonly delay: number };
}

export interface IJobsOptions {
  /** The options of the Redis connection, not a client: the module opens and closes its connections. */
  readonly connection: RedisOptions;
  /** The first part of the keys of this application in Redis. */
  readonly prefix: string;
  /** 3 attempts, from 1 second and doubling, by default. */
  readonly retry?: IJobRetry;
  /** The finished jobs that each queue keeps: 100 completed and 1000 failed by default. */
  readonly keep?: { readonly completed?: number; readonly failed?: number };
  /** How long the shutdown waits for Redis once the running jobs have finished. 5000 by default. */
  readonly shutdownTimeoutMs?: number;
}

export type IJobsAsyncOptions = Pick<ModuleMetadata, 'imports'> &
  Pick<FactoryProvider<IJobsOptions | Promise<IJobsOptions>>, 'inject' | 'useFactory'>;

/** The options with their defaults. */
export interface IResolvedJobsOptions {
  readonly connection: RedisOptions;
  readonly prefix: string;
  readonly retry: IJobRetry;
  readonly keep: { readonly completed: number; readonly failed: number };
  readonly shutdownTimeoutMs: number;
}

export const OPTIONS = Symbol('JOBS_OPTIONS');

const isRedisUrl = (url: string): boolean => URL.canParse(url) && ['redis:', 'rediss:'].includes(new URL(url).protocol);

/** Checks the options and fills their defaults. */
export function resolveOptions({ connection, prefix, retry, keep, shutdownTimeoutMs = 5_000 }: IJobsOptions): IResolvedJobsOptions {
  // A client of the application could not be closed here when Redis is down.
  if ('duplicate' in connection) {
    throw new TypeError('JobsModule: connection must be the options of a Redis connection, not a client');
  }
  // ioredis takes any other text as the path of a socket, and writes it whole in its errors.
  if (connection.url !== undefined && !isRedisUrl(connection.url)) {
    throw new TypeError('JobsModule: connection.url must be a redis:// or rediss:// URL');
  }
  if ('keyPrefix' in connection && connection.keyPrefix) {
    throw new TypeError('JobsModule: connection.keyPrefix does not work with BullMQ, use prefix');
  }
  if (!prefix) throw new TypeError('JobsModule: prefix must not be empty');
  if (retry && !(Number.isInteger(retry.attempts) && retry.attempts > 0)) {
    throw new TypeError('JobsModule: retry.attempts must be an integer > 0');
  }
  if (!(Number.isFinite(shutdownTimeoutMs) && shutdownTimeoutMs >= 0)) {
    throw new TypeError('JobsModule: shutdownTimeoutMs must be a finite number >= 0');
  }
  return {
    connection,
    prefix,
    retry: retry ?? { attempts: 3, backoff: { type: 'exponential', delay: 1_000 } },
    keep: { completed: keep?.completed ?? 100, failed: keep?.failed ?? 1_000 },
    shutdownTimeoutMs,
  };
}

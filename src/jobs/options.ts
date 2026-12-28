import type { ConnectionOptions } from 'node:tls';

import type { FactoryProvider, ModuleMetadata } from '@nestjs/common';
import type { RedisOptions } from 'bullmq';

import type { IJobsBackend } from './backend.js';
import type { IJobRetry } from './queue-job-publisher.js';

/** BullMQ on Redis. It takes the options of the connection, such as `url`, and not a client: the module opens and closes its connections. */
export type RedisJobsBackendOptions = RedisOptions & { readonly type: 'redis' };

/**
 * BullMQ on PostgreSQL, with the schema of `prefix`, where the application runs `runMigrations` of BullMQ in its
 * deployment. It takes the options of the connection, and not a pool: the module opens and closes its connections.
 */
export type PostgresJobsBackendOptions = Readonly<{
  type: 'postgres';
  /** A `postgres://` or `postgresql://` URL, without `options`. */
  url?: string;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  ssl?: boolean | ConnectionOptions;
  /** The connections of each pool. */
  max?: number;
}>;

export interface IJobsOptions {
  /** What runs the jobs: one of the kit, which needs only its own libraries, or one of the application. */
  readonly backend: RedisJobsBackendOptions | PostgresJobsBackendOptions | IJobsBackend;
  /** The namespace of the queues of this application. With `postgres`, the name of a schema. */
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
  readonly backend: IJobsOptions['backend'];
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

function assertPostgres(backend: PostgresJobsBackendOptions, prefix: string): void {
  // The schema could not be set in it.
  if ('query' in backend) throw new TypeError('JobsModule: backend must have the options of a PostgreSQL connection, not a pool or a client');
  const { url } = backend;
  if (url !== undefined) {
    const parsed = URL.canParse(url) ? new URL(url) : undefined;
    if (!parsed || !['postgres:', 'postgresql:'].includes(parsed.protocol)) {
      throw new TypeError('JobsModule: backend.url must be a postgres:// or postgresql:// URL');
    }
    // `pg` would let them win over the ones that set the schema.
    if (parsed.searchParams.has('options')) throw new TypeError('JobsModule: backend.url must not have "options"');
  }
  // PostgreSQL cuts a longer name, and BullMQ takes no other characters.
  if (!/^[A-Za-z_][A-Za-z0-9_$]{0,62}$/.test(prefix)) {
    throw new TypeError('JobsModule: with postgres, prefix must be a name of a schema: letters, digits, "_" or "$", 63 at most');
  }
}

/** Not by `publish`, which a client of Redis also has. */
export const isBackend = (backend: IJobsOptions['backend']): backend is IJobsBackend => 'scheduleDates' in backend;

function assertBackend(backend: Exclude<IJobsOptions['backend'], IJobsBackend>, prefix: string): void {
  if (backend.type === 'redis') assertRedis(backend);
  else if (backend.type === 'postgres') assertPostgres(backend, prefix);
  // The type can come from an environment variable.
  else throw new TypeError('JobsModule: backend.type must be "redis" or "postgres", or backend an IJobsBackend');
}

/** Checks the options and fills their defaults. */
export function resolveOptions({ backend, prefix, retry, keep, shutdownTimeoutMs = 5_000 }: IJobsOptions): IResolvedJobsOptions {
  if (!prefix) throw new TypeError('JobsModule: prefix must not be empty');
  if (!isBackend(backend)) assertBackend(backend, prefix);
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

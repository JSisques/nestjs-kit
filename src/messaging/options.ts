import type { IRetryPolicyOptions } from '@jsisques/ddd-kit/infrastructure';
import type { RedisOptions } from 'bullmq';

/** BullMQ on Redis. It takes the options of the connection, such as `url`, and not a client: the module opens and closes its connections. */
export type RedisMessagingBackendOptions = RedisOptions & { readonly type: 'redis' };

export interface IMessagingOptions {
  /** What carries the events. The application installs only the libraries of the one that it chooses. */
  readonly backend: RedisMessagingBackendOptions;
  /** Sends the outbox. */
  readonly relay?: {
    /** One queue per subscriber. Every event goes to all of them. */
    readonly queues: readonly string[];
    /** The wait between two passes. 1000 by default. */
    readonly intervalMs?: number;
  };
  /** Handles the events of one queue. */
  readonly consumer?: {
    readonly queue: string;
    /** 1 by default. */
    readonly concurrency?: number;
    /** 3 attempts, from 100 ms up to 10 s, by default. */
    readonly retry?: IRetryPolicyOptions;
  };
}

export const OPTIONS = Symbol('MESSAGING_OPTIONS');

export function assertBackend(backend: RedisMessagingBackendOptions | undefined): void {
  // A client of the application could not be closed here when Redis is down.
  if (backend && 'duplicate' in backend) throw new TypeError('MessagingModule: backend must have the options of a Redis connection, not a client');
  // The type can come from an environment variable, and code without types may still have the old `connection`.
  if (backend?.type !== 'redis') throw new TypeError('MessagingModule: backend.type must be "redis"');
}

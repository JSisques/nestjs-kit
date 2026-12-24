import type { IRetryPolicyOptions } from '@jsisques/ddd-kit/infrastructure';
import type { RedisOptions } from 'bullmq';

export interface IMessagingOptions {
  /** The options of the Redis connection, not a client: the module opens and closes its connections. */
  readonly connection: RedisOptions;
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

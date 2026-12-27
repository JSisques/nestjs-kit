import {
  JobNotPublishedException,
  type IJobContract,
  type IJobPublisher,
  type IStandardSchemaV1,
  type StandardOutput,
} from '@jsisques/ddd-kit/application';
import type { OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';

import type { IJobRetry, IResolvedJobsOptions } from './options.js';
import { withoutCommand } from './redis.js';

/** The contract of a job of another application, which has its own prefix. */
export interface IQueueJobContract<TSchema extends IStandardSchemaV1 = IStandardSchemaV1> extends IJobContract<TSchema> {
  /** The `prefix` of the application that runs the job. The one of this application by default. */
  readonly prefix?: string;
}

export interface IQueueJobPublisher extends IJobPublisher {
  /** `retry` changes the retries of this job. */
  publish<TSchema extends IStandardSchemaV1>(
    contract: IQueueJobContract<TSchema>,
    job: { readonly id: string; readonly data: StandardOutput<TSchema> },
    retry?: Partial<IJobRetry>,
  ): Promise<void>;
}

/** Enqueues jobs, and fails when it cannot confirm that one is in its queue. */
export class JobPublisher implements IQueueJobPublisher, OnApplicationShutdown {
  private readonly queues = new Map<string, Queue>();

  constructor(
    private readonly client: Redis,
    private readonly options: IResolvedJobsOptions,
  ) {}

  async publish<TSchema extends IStandardSchemaV1>(
    { prefix = this.options.prefix, queue: queueName, name }: IQueueJobContract<TSchema>,
    { id, data }: { readonly id: string; readonly data: StandardOutput<TSchema> },
    retry?: Partial<IJobRetry>,
  ): Promise<void> {
    // Without a connection, BullMQ waits until there is one.
    if (this.client.status !== 'ready') throw new JobNotPublishedException(name, new Error('Redis is not connected'));

    const key = `${prefix}:${queueName}`;
    let queue: Queue | undefined;
    try {
      queue = this.queues.get(key) ?? this.open(prefix, queueName);
      this.queues.set(key, queue);
      await queue.add(name, data, { ...this.options.retry, ...retry, jobId: id });
    } catch (error) {
      // A queue that lost Redis while it was created never works again.
      if (queue && this.queues.get(key) === queue) this.queues.delete(key);
      // It only removes its listeners: the connection is shared.
      void queue?.close().catch(() => {});
      throw new JobNotPublishedException(name, withoutCommand(error));
    }
  }

  // After the server has closed, so no request is left without it.
  onApplicationShutdown(): void {
    this.client.disconnect();
  }

  private open(prefix: string, name: string): Queue {
    const queue = new Queue(name, { connection: this.client, prefix });
    // `add` rejects with it, and the connection logs its own.
    queue.on('error', () => {});
    return queue;
  }
}

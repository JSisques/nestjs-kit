import type { ILogger } from '@jsisques/ddd-kit/application';
import { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';

import type { IJobsBackend, IJobsSettings, IRunnableJob, IScheduleDates } from './backend.js';
import { assertSchedule, JobWorkers, telemetryOf, type IWorkersDriver } from './bullmq-workers.js';
import type { RedisJobsBackendOptions } from './options.js';
import type { IJobRetry } from './queue-job-publisher.js';
import { openRedis } from './redis.js';
import { withoutCommand } from './without-command.js';

/** The time that Redis has to answer who cannot wait: a publisher or a health check. */
const ANSWER_TIMEOUT_MS = 2_000;

/** One hash for each application, with the dates of its schedules. The keys of BullMQ have the queue and one more part. */
const datesKey = (prefix: string) => `${prefix}:schedules`;

/** Unless it is stored already. */
const storeFirstSeen = (client: Redis, prefix: string, queue: string): Promise<number> =>
  client.hsetnx(datesKey(prefix), `${queue}:since`, Date.now());

/** Runs the jobs with BullMQ on Redis. */
export class RedisJobsBackend implements IJobsBackend {
  /** The connection that never waits for Redis, for what has to answer at once. */
  private readonly client: Redis;
  /** The queues that it publishes to, by prefix and name. */
  private readonly queues = new Map<string, Queue>();
  private workers: JobWorkers | undefined;

  constructor(
    private readonly options: RedisJobsBackendOptions,
    private readonly logger: ILogger,
  ) {
    const own = {
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      commandTimeout: ANSWER_TIMEOUT_MS,
      // ioredis keeps each command that timed out for as long as the connection is open.
      socketTimeout: ANSWER_TIMEOUT_MS,
    };
    this.client = openRedis(options, own, logger).client;
  }

  assertJob(job: IRunnableJob): void {
    assertSchedule(job);
  }

  async publish(
    { prefix, queue: queueName, name }: { prefix: string; queue: string; name: string },
    { id, data, traceContext }: { id: string; data: unknown; traceContext?: string | undefined },
    retry: IJobRetry,
  ): Promise<void> {
    // Without a connection, BullMQ waits until there is one.
    this.assertConnected();
    const key = `${prefix}:${queueName}`;
    let queue: Queue | undefined;
    try {
      queue = this.queues.get(key) ?? this.openQueue(prefix, queueName);
      this.queues.set(key, queue);
      await queue.add(name, data, { ...retry, jobId: id, ...telemetryOf(traceContext) });
    } catch (error) {
      // A queue that lost Redis while it was created never works again.
      if (queue && this.queues.get(key) === queue) this.queues.delete(key);
      // It only removes its listeners: the connection is shared.
      void queue?.close().catch(() => {});
      throw withoutCommand(error);
    }
  }

  async check(): Promise<void> {
    this.assertConnected();
    await this.answer(this.client.ping());
  }

  async scheduleDates({ prefix, queue }: { prefix: string; queue: string }): Promise<IScheduleDates> {
    this.assertConnected();
    const [since, finished] = await this.answer(this.client.hmget(datesKey(prefix), `${queue}:since`, `${queue}:finished`));
    if (since != null) return { since: Number(since), finished: finished == null ? undefined : Number(finished) };
    // Its job has not started yet, or Redis lost its data, and the schedule with it.
    await this.answer(storeFirstSeen(this.client, prefix, queue));
    return { since: Date.now(), finished: undefined };
  }

  start(jobs: readonly IRunnableJob[], settings: IJobsSettings): void {
    this.workers = new JobWorkers(this.driver(jobs.length, settings), settings);
    this.workers.start(jobs);
  }

  async stop(): Promise<void> {
    await this.workers?.stop();
  }

  close(): void {
    this.client.disconnect();
  }

  /** The jobs share one connection, which waits for Redis. */
  private driver(jobs: number, { prefix }: IJobsSettings): IWorkersDriver {
    // BullMQ asks for no limit of retries.
    const { client, report } = openRedis(this.options, { maxRetriesPerRequest: null }, this.logger);
    // Each job waits for it, and Node.js warns from 11 listeners on.
    client.setMaxListeners(client.getMaxListeners() + jobs);
    /** The connections that BullMQ opens to wait for jobs, one for each worker. */
    const blocking: Redis[] = [];
    const duplicate = client.duplicate.bind(client);
    client.duplicate = (override) => {
      const copy = duplicate(override);
      blocking.push(copy);
      return copy;
    };
    return {
      report,
      isAnswering: () => client.status === 'ready',
      cut: () => {
        for (const connection of [client, ...blocking]) connection.disconnect();
      },
      link: () => ({
        // A queue or a worker that BullMQ creates without Redis may never work.
        ready: async () => {
          if (client.status !== 'ready') await new Promise<void>((resolve) => client.once('ready', () => resolve()));
        },
        createQueue: (name) => new Queue(name, { connection: client, prefix }),
        createWorker: (name, processor, options) => new Worker(name, processor, { ...options, connection: client, prefix }),
        storeFirstSeen: (queue) => storeFirstSeen(client, prefix, queue),
        // BullMQ completes the job later through the same connection, so Redis gets this first.
        ran: (queue) => client.hset(datesKey(prefix), `${queue}:finished`, Date.now()),
      }),
    };
  }

  private assertConnected(): void {
    if (this.client.status !== 'ready') throw new Error('Redis is not connected');
  }

  private async answer<T>(command: Promise<T>): Promise<T> {
    try {
      return await command;
    } catch (error) {
      throw withoutCommand(error);
    }
  }

  private openQueue(prefix: string, name: string): Queue {
    const queue = new Queue(name, { connection: this.client, prefix });
    // `add` rejects with it, and the connection logs its own.
    queue.on('error', () => {});
    return queue;
  }
}

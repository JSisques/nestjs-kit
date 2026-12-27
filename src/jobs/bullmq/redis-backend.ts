import { setTimeout as sleep } from 'node:timers/promises';

import { InvalidJobDataException, type ILogger } from '@jsisques/ddd-kit/application';
import { defaultRepeatStrategy, Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';

import type { IJobsBackend, IRunnableJob, IScheduleDates } from '../backend.js';
import type { IResolvedJobsOptions } from '../options.js';
import type { IJobRetry } from '../queue-job-publisher.js';
import type { IQueueJobSchedule } from '../queue-job.decorator.js';
import { openRedis, withoutCommand } from './redis.js';

/** The time that Redis has to answer who cannot wait: a publisher or a health check. */
const ANSWER_TIMEOUT_MS = 2_000;

/** The wait before a job whose start failed is started again. */
const START_RETRY_MS = 1_000;

const toRepeat = ({ pattern, tz }: IQueueJobSchedule) => ({ pattern, ...(tz !== undefined && { tz }) });

/** Runs the jobs with BullMQ on Redis, each queue with its own worker. */
export class RedisJobsBackend implements IJobsBackend {
  /** The connection that never waits for Redis, for what has to answer at once. */
  private readonly client: Redis;
  /** The queues that it publishes to, by prefix and name. */
  private readonly queues = new Map<string, Queue>();
  /** The connection of the workers, which waits for Redis. */
  private worker: { client: Redis; report: (error: unknown) => void } | undefined;
  private readonly workers = new Set<Worker>();
  private readonly running = new Set<Promise<void>>();
  /** The connections that BullMQ opens to wait for jobs, one for each worker. */
  private readonly blocking: Redis[] = [];
  private readonly stopping = new AbortController();

  constructor(
    private readonly options: IResolvedJobsOptions,
    private readonly logger: ILogger,
  ) {
    const own = {
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      commandTimeout: ANSWER_TIMEOUT_MS,
      // ioredis keeps each command that timed out for as long as the connection is open.
      socketTimeout: ANSWER_TIMEOUT_MS,
    };
    this.client = openRedis(options.backend, own, logger).client;
  }

  isValidSchedule(schedule: IQueueJobSchedule): boolean {
    try {
      return schedule.pattern.trim() !== '' && Boolean(defaultRepeatStrategy(Date.now(), toRepeat(schedule)));
    } catch {
      return false;
    }
  }

  async publish(
    { prefix, queue: queueName, name }: { prefix: string; queue: string; name: string },
    { id, data }: { id: string; data: unknown },
    retry: IJobRetry,
  ): Promise<void> {
    // Without a connection, BullMQ waits until there is one.
    this.assertConnected();
    const key = `${prefix}:${queueName}`;
    let queue: Queue | undefined;
    try {
      queue = this.queues.get(key) ?? this.openQueue(prefix, queueName);
      this.queues.set(key, queue);
      await queue.add(name, data, { ...retry, jobId: id });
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

  async scheduleDates(queue: string): Promise<IScheduleDates> {
    this.assertConnected();
    const [since, finished] = await this.answer(this.client.hmget(this.datesKey, `${queue}:since`, `${queue}:finished`));
    if (since != null) return { since: Number(since), finished: finished == null ? undefined : Number(finished) };
    // Its job has not started yet, or Redis lost its data, and the schedule with it.
    await this.answer(this.storeFirstSeen(this.client, queue));
    return { since: Date.now(), finished: undefined };
  }

  start(jobs: readonly IRunnableJob[]): void {
    // BullMQ asks for no limit of retries.
    const { client, report } = openRedis(this.options.backend, { maxRetriesPerRequest: null }, this.logger);
    // Each job waits for it, and Node.js warns from 11 listeners on.
    client.setMaxListeners(client.getMaxListeners() + jobs.length);
    const duplicate = client.duplicate.bind(client);
    client.duplicate = (override) => {
      const copy = duplicate(override);
      this.blocking.push(copy);
      return copy;
    };
    this.worker = {
      client,
      // The shutdown closes connections that are in use.
      report: (error) => {
        if (!this.stopping.signal.aborted) report(error);
      },
    };
    for (const job of jobs) void this.startJob(client, job);
  }

  async stop(): Promise<void> {
    this.stopping.abort();
    if (!this.worker) return;
    const { client } = this.worker;
    const { shutdownTimeoutMs } = this.options;
    const closed = Promise.allSettled([...this.workers].map((worker) => worker.close())).then(() => true);
    for (;;) {
      while (this.running.size > 0) await Promise.allSettled(this.running);
      // BullMQ still has to tell Redis how they ended, and waits for it without a limit. Such a job is delivered again.
      if (client.status !== 'ready') break;
      const ended = await Promise.race([closed, sleep(shutdownTimeoutMs, false, { ref: false })]);
      // Redis may have been giving a job when the shutdown began.
      if (ended || this.running.size === 0) break;
    }
    for (const connection of [client, ...this.blocking]) connection.disconnect();
  }

  close(): void {
    this.client.disconnect();
  }

  /** One hash for each application, with the dates of its schedules. The keys of BullMQ have the queue and one more part. */
  private get datesKey(): string {
    return `${this.options.prefix}:schedules`;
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

  /** Unless it is stored already. */
  private storeFirstSeen(client: Redis, queue: string): Promise<number> {
    return client.hsetnx(this.datesKey, `${queue}:since`, Date.now());
  }

  private openQueue(prefix: string, name: string): Queue {
    const queue = new Queue(name, { connection: this.client, prefix });
    // `add` rejects with it, and the connection logs its own.
    queue.on('error', () => {});
    return queue;
  }

  private async startJob(client: Redis, job: IRunnableJob): Promise<void> {
    const { signal } = this.stopping;
    while (!signal.aborted) {
      try {
        // A queue or a worker that BullMQ creates without Redis may never work.
        if (client.status !== 'ready') await new Promise<void>((resolve) => client.once('ready', () => resolve()));
        await this.schedule(client, job);
        if (!signal.aborted) await this.work(client, job);
        return;
      } catch (error) {
        this.worker?.report(error);
        // Rejects when the shutdown aborts it.
        await sleep(START_RETRY_MS, undefined, { signal }).catch(() => {});
      }
    }
  }

  private async schedule(client: Redis, { queue: name, schedule }: IRunnableJob): Promise<void> {
    if (!schedule) return;
    const { prefix, retry } = this.options;
    const queue = new Queue(name, { connection: client, prefix });
    queue.on('error', (error) => this.worker?.report(error));
    try {
      // Stored in Redis, so a slow run does not overlap in any replica.
      await queue.setGlobalConcurrency(1);
      await queue.upsertJobScheduler(name, toRepeat(schedule), { name, opts: { ...retry } });
      await this.storeFirstSeen(client, name);
    } finally {
      // It only removes its listeners: the connection is shared.
      await queue.close();
    }
  }

  private async work(client: Redis, job: IRunnableJob): Promise<void> {
    const { prefix, keep } = this.options;
    const process = (delivery: Job): Promise<void> => {
      const run = this.run(client, job, delivery);
      this.running.add(run);
      return run.finally(() => this.running.delete(run));
    };
    const worker = new Worker(job.queue, process, {
      connection: client,
      prefix,
      concurrency: job.concurrency,
      removeOnComplete: { count: keep.completed },
      removeOnFail: { count: keep.failed },
      autorun: false,
    });
    worker.on('error', (error) => this.worker?.report(error));
    worker.on('stalled', (id) => job.onStalled(id));
    // BullMQ fails a job that stalls too many times without running it.
    worker.on('failed', (failed, error) => {
      if (failed?.deferredFailure) job.onAbandoned(failed.id!, error);
    });
    this.workers.add(worker);
    try {
      await worker.waitUntilReady();
    } catch (error) {
      this.workers.delete(worker);
      void worker.close(true);
      throw error;
    }
    void worker.run().catch((error: unknown) => this.worker?.report(error));
  }

  private async run(client: Redis, job: IRunnableJob, { id, name, data, attemptsMade }: Job): Promise<void> {
    try {
      await job.run({ id: id!, name, data, attempt: attemptsMade + 1 });
    } catch (error) {
      // A retry would not fix the data.
      throw error instanceof InvalidJobDataException ? new UnrecoverableError(error.message) : error;
    }
    // Also without `maxSilenceMs`, so the date is not an old one when it is added. Not awaited: BullMQ completes
    // the job later through the same connection, so Redis gets this first.
    if (job.schedule) {
      client.hset(this.datesKey, `${job.queue}:finished`, Date.now()).catch((error: unknown) => this.worker?.report(error));
    }
  }
}

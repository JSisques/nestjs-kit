import { setTimeout as sleep } from 'node:timers/promises';

import { InvalidJobDataException, runWithMessage, type IJobHandler, type ILogger } from '@jsisques/ddd-kit/application';
import type { OnApplicationBootstrap, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { DiscoveryService } from '@nestjs/core';
import { Queue, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';

import { assertSingleton } from '../../shared/assert-singleton.js';
import { jobUuid } from './job-uuid.js';
import type { IResolvedJobsOptions } from './options.js';
import { queueJobOf, type IQueueJobOptions } from '../queue-job.decorator.js';
import { assertQueueJob } from './assert-queue-job.js';
import { openRedis } from './redis.js';
import { storeFirstSeen, storeGoodRun, type SchedulesHealthIndicator } from './schedules.health-indicator.js';

/** The wait before a job whose start failed is started again. */
const START_RETRY_MS = 1_000;

/** Runs the providers marked with `@QueueJob`, each one with its own worker. */
export class JobRunner implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly handlers = new Map<string, { options: IQueueJobOptions; handler: IJobHandler }>();
  private readonly workers = new Set<Worker>();
  private readonly running = new Set<Promise<void>>();
  private readonly stop = new AbortController();
  /** The connections that BullMQ opens to wait for jobs, one for each worker. */
  private readonly blocking: Redis[] = [];
  private connection: { client: Redis; report: (error: unknown) => void } | undefined;

  constructor(
    private readonly options: IResolvedJobsOptions,
    private readonly discovery: DiscoveryService,
    private readonly schedules: SchedulesHealthIndicator | null,
    private readonly logger: ILogger,
  ) {}

  onModuleInit(): void {
    const registered = new Set<unknown>();
    for (const wrapper of this.discovery.getProviders()) {
      const options = queueJobOf(wrapper);
      if (!options || registered.has(wrapper.instance)) continue;
      registered.add(wrapper.instance);
      const handler = wrapper.instance as IJobHandler;
      const { name } = handler.constructor;

      assertSingleton(wrapper, name, 'a job handler', 'Handlers must be singletons.');
      assertQueueJob(options, name);
      if (this.handlers.has(options.queue)) throw new Error(`Two jobs for the queue "${options.queue}"`);
      // The indicator is created before the instances of the factories, so it does not see them.
      if (options.schedule?.maxSilenceMs !== undefined && !this.schedules?.watched.has(options.queue)) {
        throw new Error(`${name}: a job with maxSilenceMs cannot come from useFactory`);
      }
      this.handlers.set(options.queue, { options, handler });
    }
  }

  // In the background, so the application can listen and answer its health checks while Redis is down.
  onApplicationBootstrap(): void {
    if (this.handlers.size === 0) return;
    // BullMQ asks for no limit of retries.
    const { client, report } = openRedis(this.options.connection, { maxRetriesPerRequest: null }, this.logger);
    // Each job waits for it, and Node.js warns from 11 listeners on.
    client.setMaxListeners(client.getMaxListeners() + this.handlers.size);
    const duplicate = client.duplicate.bind(client);
    client.duplicate = (override) => {
      const copy = duplicate(override);
      this.blocking.push(copy);
      return copy;
    };
    this.connection = {
      client,
      // The shutdown closes connections that are in use.
      report: (error) => {
        if (!this.stop.signal.aborted) report(error);
      },
    };
    for (const { options, handler } of this.handlers.values()) void this.start(client, options, handler);
  }

  // Not later: the database closes on application shutdown, and the jobs still use it here.
  async onModuleDestroy(): Promise<void> {
    this.stop.abort();
    if (!this.connection) return;
    const { client } = this.connection;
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

  private async start(client: Redis, options: IQueueJobOptions, handler: IJobHandler): Promise<void> {
    const { signal } = this.stop;
    while (!signal.aborted) {
      try {
        // A queue or a worker that BullMQ creates without Redis may never work.
        if (client.status !== 'ready') await new Promise<void>((resolve) => client.once('ready', () => resolve()));
        await this.schedule(client, options);
        if (!signal.aborted) await this.work(client, options, handler);
        return;
      } catch (error) {
        this.connection?.report(error);
        // Rejects when the shutdown aborts it.
        await sleep(START_RETRY_MS, undefined, { signal }).catch(() => {});
      }
    }
  }

  private async schedule(client: Redis, { queue: name, schedule }: IQueueJobOptions): Promise<void> {
    if (!schedule) return;
    const { prefix, retry } = this.options;
    const { pattern, tz } = schedule;
    const queue = new Queue(name, { connection: client, prefix });
    queue.on('error', (error) => this.connection?.report(error));
    try {
      // Stored in Redis, so a slow run does not overlap in any replica.
      await queue.setGlobalConcurrency(1);
      await queue.upsertJobScheduler(name, { pattern, ...(tz !== undefined && { tz }) }, { name, opts: { ...retry } });
      await storeFirstSeen(client, prefix, name);
    } finally {
      // It only removes its listeners: the connection is shared.
      await queue.close();
    }
  }

  private async work(client: Redis, options: IQueueJobOptions, handler: IJobHandler): Promise<void> {
    const { queue, concurrency = 1 } = options;
    const { prefix, keep } = this.options;
    const process = (job: Job): Promise<void> => {
      const run = this.run(client, options, handler, job);
      this.running.add(run);
      return run.finally(() => this.running.delete(run));
    };
    const worker = new Worker(queue, process, {
      connection: client,
      prefix,
      concurrency,
      removeOnComplete: { count: keep.completed },
      removeOnFail: { count: keep.failed },
      autorun: false,
    });
    worker.on('error', (error) => this.connection?.report(error));
    // Its replica stopped in the middle, so nothing else logs it.
    worker.on('stalled', (jobId) => this.logger.log('warn', 'Job stalled', { queue, id: jobUuid(queue, jobId) }));
    // BullMQ fails a job that stalls too many times without running it.
    worker.on('failed', (job, error) => {
      if (job?.deferredFailure) this.logger.log('error', 'Job failed', { queue, id: jobUuid(queue, job.id!), error });
    });
    this.workers.add(worker);
    try {
      await worker.waitUntilReady();
    } catch (error) {
      this.workers.delete(worker);
      void worker.close(true);
      throw error;
    }
    void worker.run().catch((error: unknown) => this.connection?.report(error));
  }

  private async run(client: Redis, { queue, schema, schedule }: IQueueJobOptions, handler: IJobHandler, job: Job): Promise<void> {
    const id = jobUuid(queue, job.id!);
    const attempt = job.attemptsMade + 1;
    const context = { correlationId: id, causationId: null, userId: null, tenantId: null };
    await runWithMessage({ context, messageId: id }, async () => {
      const startedAt = performance.now();
      const fields = () => ({ queue, id, attempt, durationMs: Math.round(performance.now() - startedAt) });
      try {
        await handler.run({ id, data: await parse(schema, job) });
      } catch (error) {
        this.logger.log('error', 'Job failed', { ...fields(), error });
        throw error;
      }
      // Not awaited: BullMQ completes the job later through the same connection, so Redis gets this first.
      // Also without `maxSilenceMs`, so the date is not an old one when it is added.
      if (schedule) {
        storeGoodRun(client, this.options.prefix, queue).catch((error: unknown) => this.connection?.report(error));
      }
      this.logger.log('info', 'Job completed', fields());
    });
  }
}

/** The data comes from outside the application, and a retry would not fix it. */
async function parse(schema: IQueueJobOptions['schema'], { name, data }: Job): Promise<unknown> {
  if (!schema) return data;
  const result = await schema['~standard'].validate(data);
  if (!result.issues) return result.value;
  const cause = new InvalidJobDataException(name, result.issues);
  throw Object.assign(new UnrecoverableError(cause.message), { cause });
}

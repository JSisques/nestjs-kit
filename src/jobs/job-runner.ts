import { InvalidJobDataException, runWithMessage, type IJobHandler } from '@jsisques/ddd-kit/application';
import type { OnApplicationBootstrap, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { DiscoveryService } from '@nestjs/core';

import { assertSingleton } from '../shared/assert-singleton.js';
import { runInSpan } from '../shared/tracing.js';
import type { IJobDelivery, IJobsBackend, IJobsSettings, IRunnableJob } from './backend.js';
import { jobUuid } from './job-uuid.js';
import { queueJobOf, type IQueueJobOptions } from './queue-job.decorator.js';
import type { SchedulesHealthIndicator } from './schedules.health-indicator.js';

/** Finds the providers marked with `@QueueJob`, gives them to the backend, and does in each run what is the same in all of them. */
export class JobRunner implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly jobs = new Map<string, IRunnableJob>();

  constructor(
    private readonly backend: IJobsBackend,
    private readonly discovery: DiscoveryService,
    private readonly schedules: SchedulesHealthIndicator | null,
    private readonly settings: IJobsSettings,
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
      const job = this.toRunnable(options, handler);
      this.assertJob(job, options, name);
      if (this.jobs.has(options.queue)) throw new Error(`Two jobs for the queue "${options.queue}"`);
      this.jobs.set(options.queue, job);
    }
  }

  // In the background, so the application can listen and answer its health checks while the backend is down.
  onApplicationBootstrap(): void {
    if (this.jobs.size > 0) this.backend.start([...this.jobs.values()], this.settings);
  }

  // Not later: the database closes on application shutdown, and the jobs still use it here.
  async onModuleDestroy(): Promise<void> {
    await this.backend.stop();
  }

  /** Stops the start for what the backend would only reject later, once it is connected. */
  private assertJob(job: IRunnableJob, { queue, concurrency, schedule }: IQueueJobOptions, name: string): void {
    if (!queue || queue.includes(':')) throw new Error(`${name}: the name of a queue must not be empty nor have ":"`);
    if (concurrency !== undefined && !(Number.isInteger(concurrency) && concurrency > 0)) {
      throw new Error(`${name}: concurrency must be an integer > 0`);
    }
    try {
      this.backend.assertJob(job);
    } catch (error) {
      throw new Error(`${name}: ${(error as Error).message}`, { cause: error });
    }
    const maxSilenceMs = schedule?.maxSilenceMs;
    if (maxSilenceMs === undefined) return;
    if (!(Number.isFinite(maxSilenceMs) && maxSilenceMs > 0)) throw new Error(`${name}: maxSilenceMs must be a finite number > 0`);
    // The indicator is created before the instances of some factories, so it leaves out all of them.
    if (!this.schedules?.watched.has(queue)) throw new Error(`${name}: a job with maxSilenceMs cannot come from useFactory`);
  }

  private toRunnable(options: IQueueJobOptions, handler: IJobHandler): IRunnableJob {
    const { queue, concurrency = 1, schedule } = options;
    return {
      queue,
      concurrency,
      schedule,
      run: (delivery) => runInSpan(queue, () => this.run(options, handler, delivery), { traceContext: parseTrace(delivery.traceContext) }),
      onStalled: (id) => this.settings.logger.log('warn', 'Job stalled', { queue, id: jobUuid(queue, id) }),
      onAbandoned: (id, error) => this.settings.logger.log('error', 'Job failed', { queue, id: jobUuid(queue, id), error }),
    };
  }

  private async run({ queue, schema }: IQueueJobOptions, handler: IJobHandler, delivery: IJobDelivery): Promise<void> {
    const id = jobUuid(queue, delivery.id);
    const context = { correlationId: id, causationId: null, userId: null, tenantId: null };
    await runWithMessage({ context, messageId: id }, async () => {
      const startedAt = performance.now();
      const fields = () => ({ queue, id, attempt: delivery.attempt, durationMs: Math.round(performance.now() - startedAt) });
      try {
        await handler.run({ id, data: await parse(schema, delivery) });
      } catch (error) {
        this.settings.logger.log('error', 'Job failed', { ...fields(), error });
        throw error;
      }
      this.settings.logger.log('info', 'Job completed', fields());
    });
  }
}

/** Anything can be in a queue, and the job must run anyway. */
function parseTrace(traceContext = 'null'): unknown {
  try {
    return JSON.parse(traceContext);
  } catch {
    return undefined;
  }
}

/** The data comes from outside the application. */
async function parse(schema: IQueueJobOptions['schema'], { name, data }: IJobDelivery): Promise<unknown> {
  if (!schema) return data;
  const result = await schema['~standard'].validate(data);
  if (result.issues) throw new InvalidJobDataException(name, result.issues);
  return result.value;
}

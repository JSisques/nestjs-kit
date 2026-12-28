import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { InvalidJobDataException, type IJobHandler, type IJobRun, type ILogger, type IStandardSchemaV1 } from '@jsisques/ddd-kit/application';
import { Module, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { expect, it, vi } from 'vitest';

import {
  JOB_PUBLISHER,
  JobsModule,
  LOGGER,
  QueueJob,
  type IJobRetry,
  type IJobsBackend,
  type IJobsSettings,
  type IQueueJobPublisher,
  type IRunnableJob,
  type IScheduleDates,
} from './index.js';

/** A backend of an application, with what the types that `/jobs` exports say. It has no schedules. */
class MemoryBackend implements IJobsBackend {
  readonly calls: string[] = [];
  settings: IJobsSettings | undefined;
  private readonly jobs = new Map<string, IRunnableJob>();
  private readonly ids = new Set<string>();
  private readonly running = new Set<Promise<void>>();

  assertJob({ schedule }: IRunnableJob): void {
    if (schedule) throw new Error('the memory backend has no schedules');
  }

  async publish(
    { prefix, queue, name }: { prefix: string; queue: string; name: string },
    { id, data }: { id: string; data: unknown },
    { attempts }: IJobRetry,
  ): Promise<void> {
    const job = this.jobs.get(`${prefix}:${queue}`);
    if (!job) throw new Error('nothing runs this queue');
    if (this.ids.has(`${prefix}:${queue}:${id}`)) return;
    this.ids.add(`${prefix}:${queue}:${id}`);
    const run = this.run(job, { id, name, data }, attempts).finally(() => this.running.delete(run));
    this.running.add(run);
  }

  async check(): Promise<void> {}

  async scheduleDates(): Promise<IScheduleDates> {
    throw new Error('it has no schedules');
  }

  start(jobs: readonly IRunnableJob[], settings: IJobsSettings): void {
    this.settings = settings;
    for (const job of jobs) this.jobs.set(`${settings.prefix}:${job.queue}`, job);
  }

  async stop(): Promise<void> {
    await Promise.all(this.running);
    this.calls.push('stop');
  }

  close(): void {
    this.calls.push('close');
  }

  private async run(job: IRunnableJob, delivery: { id: string; name: string; data: unknown }, attempts: number): Promise<void> {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await job.run({ ...delivery, attempt });
      } catch (error) {
        if (error instanceof InvalidJobDataException) return;
      }
    }
  }
}

const note = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (value: unknown) => (typeof (value as { n?: unknown }).n === 'number' ? { value } : { issues: [{ message: 'n must be a number' }] }),
  },
} as IStandardSchemaV1<unknown, { n: number }>;

const contract = { queue: 'notes', name: 'note', data: note };

const start = async (backend: IJobsBackend, provider: Type, isAsync = false) => {
  const log = vi.fn<ILogger['log']>();
  const options = { backend, prefix: 'my-app' };

  @Module({ providers: [{ provide: LOGGER, useValue: { log } }], exports: [LOGGER] })
  class LogModule {}

  @Module({
    imports: [LogModule, isAsync ? JobsModule.forRootAsync({ useFactory: () => options }) : JobsModule.forRoot(options)],
    providers: [provider],
  })
  class AppModule {}

  const app = await NestFactory.createApplicationContext(AppModule, { logger: false, abortOnError: false });
  return { app, jobs: app.get<IQueueJobPublisher>(JOB_PUBLISHER), logged: (message: string) => log.mock.calls.filter((call) => call[1] === message) };
};

it.each([
  ['forRoot', false],
  ['forRootAsync', true],
])('should run and publish the jobs with the backend that the application gives to %s', async (_name, isAsync) => {
  const runs: IJobRun[] = [];
  @QueueJob({ queue: 'notes', schema: note })
  class Notes implements IJobHandler<{ n: number }> {
    async run(job: IJobRun<{ n: number }>): Promise<void> {
      runs.push(job);
      if (runs.length === 1) throw new Error('boom');
    }
  }
  const backend = new MemoryBackend();
  const { app, jobs, logged } = await start(backend, Notes, isAsync);
  const job = { id: randomUUID(), data: { n: 1 } };

  await jobs.publish(contract, job);
  await jobs.publish(contract, job);
  await jobs.publish(contract, { id: randomUUID(), data: { n: 'private' } as unknown as { n: number } });
  await expect(jobs.publish({ ...contract, prefix: 'other' }, job)).rejects.toMatchObject({ code: 'JOB_NOT_PUBLISHED' });
  await app.close();

  // Failed once and tried again. The invalid one never reached the handler.
  expect(runs).toStrictEqual([job, job]);
  expect(logged('Job completed')).toMatchObject([['info', 'Job completed', { queue: 'notes', id: job.id, attempt: 2 }]]);
  expect(logged('Job failed')).toHaveLength(2);
  expect(backend.settings).toMatchObject({
    prefix: 'my-app',
    retry: { attempts: 3, backoff: { type: 'exponential', delay: 1_000 } },
    keep: { completed: 100, failed: 1_000 },
    shutdownTimeoutMs: 5_000,
  });
  expect(backend.calls).toStrictEqual(['stop', 'close']);
});

it('should not start with a job that the backend cannot run, and say why', async () => {
  @QueueJob({ queue: 'nightly', schedule: { pattern: '0 0 * * *' } })
  class Nightly implements IJobHandler {
    async run(): Promise<void> {}
  }
  const backend = new MemoryBackend();

  await expect(start(backend, Nightly)).rejects.toThrow('Nightly: the memory backend has no schedules');

  expect(backend.settings).toBeUndefined();
});

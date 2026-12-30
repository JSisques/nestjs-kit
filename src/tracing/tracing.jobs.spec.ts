import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import { Command, type ICommandBus, type ICommandHandler, type IJobHandler } from '@jsisques/ddd-kit/application';
import { Inject } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { createPostgresBackend, PostgresConnection, Queue, runMigrations } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { COMMAND_BUS, CommandHandler, CqrsModule } from '../cqrs/index.js';
import { JOB_PUBLISHER, JobsModule, QueueJob, type IJobsOptions, type IQueueJobPublisher } from '../jobs/index.js';
import { LoggingModule } from '../logging/index.js';
import { TracingModule } from './index.js';

let postgres: StartedPostgreSqlContainer;
let redis: StartedRedisContainer;
const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

beforeAll(async () => {
  [postgres, redis] = await Promise.all([
    new PostgreSqlContainer('postgres:18-alpine').start(),
    new RedisContainer('redis:8-alpine').start(),
  ]);
  const admin = new PostgresConnection({ connectionString: postgres.getConnectionUri(), schema: 'jobs' });
  const client = await admin.pool.connect();
  await runMigrations(client, 'jobs').finally(() => client.release());
  await admin.close();
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(
    new CompositePropagator({ propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()] }),
  );
  trace.setGlobalTracerProvider(provider);
}, 300_000);

afterAll(async () => {
  await provider.shutdown();
  trace.disable();
  propagation.disable();
  context.disable();
  await Promise.all([postgres?.stop(), redis?.stop()]);
}, 60_000);

class WriteNote extends Command<void> {}

@CommandHandler(WriteNote)
class WriteNoteHandler implements ICommandHandler<WriteNote> {
  async execute(): Promise<void> {}
}

const contract = {
  queue: 'note',
  name: 'write-note',
  data: { '~standard': { version: 1 as const, vendor: 'test', validate: (value: unknown) => ({ value: value as { failures: number } }) } },
};

let failuresLeft = 0;

@QueueJob({ queue: contract.queue })
class NoteJob implements IJobHandler {
  constructor(@Inject(COMMAND_BUS) private readonly commands: ICommandBus) {}

  async run(): Promise<void> {
    await this.commands.dispatch(new WriteNote());
    failuresLeft -= 1;
    if (failuresLeft >= 0) throw new TypeError('private');
  }
}

@QueueJob({ queue: 'tick', schedule: { pattern: '* * * * * *' } })
class TickJob implements IJobHandler {
  async run(): Promise<void> {}
}

const redisUrl = () => redis.getConnectionUrl();
const postgresUrl = () => postgres.getConnectionUri();

describe.each([
  {
    name: 'Redis',
    backend: (): IJobsOptions['backend'] => ({ type: 'redis', url: redisUrl() }),
    openQueue: () => new Queue(contract.queue, { connection: { url: redisUrl() }, prefix: 'jobs' }),
  },
  {
    name: 'PostgreSQL',
    backend: (): IJobsOptions['backend'] => ({ type: 'postgres', url: postgresUrl() }),
    openQueue: () =>
      new Queue(contract.queue, { connection: { connectionString: postgresUrl(), schema: 'jobs' } }, createPostgresBackend) as unknown as Queue,
  },
])('TracingModule with the jobs on $name', ({ backend, openQueue }) => {
  let app: TestingModule | undefined;
  let queue: Queue | undefined;
  const entries: Record<string, unknown>[] = [];

  const start = async (jobs = [NoteJob] as unknown[]) => {
    exporter.reset();
    entries.length = 0;
    app = await Test.createTestingModule({
      imports: [
        TracingModule,
        LoggingModule.forRoot({ destination: { write: (line: string) => void entries.push(JSON.parse(line) as Record<string, unknown>) } }),
        CqrsModule.forRoot(),
        JobsModule.forRoot({ backend: backend(), prefix: 'jobs', retry: { attempts: 2, backoff: { type: 'fixed', delay: 1 } } }),
      ],
      providers: [WriteNoteHandler, ...(jobs as [])],
    }).compile();
    await app.init();
    return app.get<IQueueJobPublisher>(JOB_PUBLISHER);
  };
  const spans = (name: string) => exporter.getFinishedSpans().filter((span) => span.name === name);

  afterEach(async () => {
    await queue?.close();
    await app?.close();
    queue = undefined;
  }, 30_000);

  it('should continue the trace of who published the job, also in a retry, without its baggage', async () => {
    const jobs = await start();
    queue = openQueue();
    failuresLeft = 1;
    const id = randomUUID();
    const baggage = propagation.createBaggage({ token: { value: 's3cret' } });

    const parent = await context.with(propagation.setBaggage(context.active(), baggage), () =>
      trace.getTracer('app').startActiveSpan('request', async (span) => {
        await vi.waitFor(() => jobs.publish(contract, { id, data: { failures: 1 } }), { timeout: 10_000 });
        span.end();
        return span.spanContext();
      }),
    );
    await vi.waitFor(async () => expect(await queue!.getJobState(id)).toBe('completed'), { timeout: 10_000 });

    const runs = spans('note');
    expect(runs).toMatchObject([
      { kind: SpanKind.CONSUMER, status: { code: SpanStatusCode.ERROR }, attributes: { 'error.type': 'TypeError' } },
      { kind: SpanKind.CONSUMER, status: { code: SpanStatusCode.UNSET }, attributes: {} },
    ]);
    expect(runs[0]!.status.message).toBeUndefined();
    for (const run of runs) {
      expect(run.spanContext().traceId).toBe(parent.traceId);
      expect(run.parentSpanContext?.spanId).toBe(parent.spanId);
    }
    expect(spans('WriteNoteHandler').map((span) => span.parentSpanContext?.spanId)).toStrictEqual(runs.map((run) => run.spanContext().spanId));
    const logged = entries.filter(({ msg }) => msg === 'Job failed' || msg === 'Job completed');
    expect(logged.map((entry) => entry['trace_id'])).toStrictEqual([parent.traceId, parent.traceId]);
    const stored = await queue.getJob(id);
    expect(stored!.data).toStrictEqual({ failures: 1 });
    expect(JSON.parse(stored!.opts.telemetry!.metadata!)).toStrictEqual({ traceparent: expect.stringContaining(parent.spanId) });
  }, 60_000);

  it.each([undefined, '{', 'null', '"text"', '{"traceparent":5}'])('should run a job with the trace context %s', async (metadata) => {
    await start();
    queue = openQueue();
    failuresLeft = 0;
    const id = randomUUID();

    await queue.add(contract.name, {}, { jobId: id, ...(metadata !== undefined && { telemetry: { metadata } }) });
    await vi.waitFor(async () => expect(await queue!.getJobState(id)).toBe('completed'), { timeout: 10_000 });

    expect(spans('note')).toHaveLength(1);
    expect(spans('note')[0]!.parentSpanContext).toBeUndefined();
  }, 60_000);

  it('should start a trace in each run of a schedule', async () => {
    await start([TickJob]);

    await vi.waitFor(() => expect(spans('tick').length).toBeGreaterThan(1), { timeout: 15_000 });

    const traces = spans('tick').map((span) => span.spanContext().traceId);
    expect(new Set(traces).size).toBe(traces.length);
    expect(spans('tick').every((span) => span.parentSpanContext === undefined)).toBe(true);
  }, 60_000);
});

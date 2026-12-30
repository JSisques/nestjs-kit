import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  currentExecutionContext,
  InvalidJobDataException,
  type IJobHandler,
  type IJobRun,
  type ILogger,
  type IStandardSchemaV1,
  type LogLevel,
} from '@jsisques/ddd-kit/application';
import { InMemoryJobPublisher } from '@jsisques/ddd-kit/infrastructure';
import { Controller, Get, Inject, Injectable, Module, Post, Scope, type INestApplication, type Provider, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { Worker } from 'bullmq';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { HealthModule } from '../health/index.js';
import { HttpErrorsModule } from '../http/index.js';
import {
  JOB_PUBLISHER,
  JobsHealthIndicator,
  JobsModule,
  LOGGER,
  QueueJob,
  type IJobsOptions,
  type IQueueJobOptions,
  type IQueueJobPublisher,
} from './index.js';
import { PASSWORD, technology, type Backend } from './technology.fixture.js';

export const EVERY_SECOND = '* * * * * *';
const NEVER_NOW = '0 0 1 1 *';
export const closers: (() => Promise<unknown>)[] = [];
let consoleError: ReturnType<typeof vi.spyOn>;

beforeAll(() => technology.start(), 300_000);

afterAll(() => technology.stop(), 60_000);

beforeEach(() => {
  // Where the libraries write the errors that nothing listens to.
  consoleError = vi.spyOn(console, 'error');
});

afterEach(async () => {
  // The applications first, then what they use.
  for (const close of closers.splice(0).reverse()) await close();
  expect(consoleError).not.toHaveBeenCalled();
  consoleError.mockRestore();
}, 30_000);

/** Between the application and its server, to cut the connection, bring it back or leave it without answers. */
export class Proxy {
  private readonly sockets = new Set<Socket>();
  private silent = false;
  up = true;
  /** Cuts when the application sends this text, which does not reach the server. */
  cutAt: string | undefined;
  /** For what the server answers and what the application sends: what they return is the last answer of the connection. */
  onAnswer: ((data: Buffer) => Buffer | undefined) | undefined;
  onSend: ((data: Buffer) => Buffer | undefined) | undefined;
  /** The connections that were opened. */
  accepted = 0;

  private constructor(private readonly server: Server) {}

  static async start(): Promise<Proxy> {
    const server = createServer((client) => proxy.accept(client));
    const proxy = new Proxy(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    closers.push(async () => {
      proxy.cut();
      await new Promise((resolve) => server.close(resolve));
    });
    return proxy;
  }

  get connection(): Backend {
    return technology.through((this.server.address() as AddressInfo).port);
  }

  get open(): number {
    return this.sockets.size;
  }

  /** The connections stay open, and nothing answers on them nor on the next ones. */
  silence(): void {
    this.silent = true;
  }

  answer(): void {
    this.silent = false;
  }

  cut(): void {
    this.up = false;
    this.drop();
  }

  /** Only the connections that are open. */
  drop(): void {
    for (const socket of this.sockets) socket.destroy();
  }

  private accept(client: Socket): void {
    client.on('error', () => {});
    if (!this.up) return void client.destroy();
    this.sockets.add(client);
    this.accepted += 1;
    const { host, port } = technology.server();
    const upstream = connect(port, host);
    upstream.on('error', () => client.destroy());
    client.on('close', () => {
      this.sockets.delete(client);
      upstream.destroy();
    });
    upstream.on('close', () => client.destroy());
    client.on('data', (data) => {
      if (this.cutAt !== undefined && data.includes(this.cutAt)) {
        this.cutAt = undefined;
        this.cut();
        return;
      }
      const last = this.onSend?.(data as Buffer);
      if (last) client.end(last);
      else if (!this.silent) upstream.write(data);
    });
    upstream.on('data', (data) => {
      const last = this.onAnswer?.(data as Buffer);
      if (last) client.end(last);
      else if (!this.silent) client.write(data);
    });
  }
}

class Entries implements ILogger {
  readonly all: { level: LogLevel; message: string; fields: Readonly<Record<string, unknown>> | undefined; correlationId: string | undefined }[] = [];

  log(level: LogLevel, message: string, fields?: Readonly<Record<string, unknown>>): void {
    this.all.push({ level, message, fields, correlationId: currentExecutionContext()?.correlationId });
  }

  of(message: string) {
    return this.all.filter((entry) => entry.message === message);
  }
}

const note = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (value: unknown) => {
      const { n } = value as { n?: unknown };
      return typeof n === 'number' ? { value: { n, parsed: true } } : { issues: [{ message: 'n must be a number' }] };
    },
  },
} as IStandardSchemaV1<unknown, { n: number; parsed: boolean }>;

export const queueName = () => `test-${randomUUID()}`;
const contractOf = (queue: string) => ({ queue, name: 'note', data: note });

/** A job for a queue of its own. */
export const jobOf = (options: Omit<IQueueJobOptions, 'queue'>, run: (job: IJobRun) => Promise<void> = async () => {}, queue = queueName()) => {
  @QueueJob({ ...options, queue })
  class TestJob implements IJobHandler {
    async run(job: IJobRun): Promise<void> {
      await run(job);
    }
  }
  return { queue, provider: TestJob as Type };
};

@Controller()
export class PublishController {
  static queue = '';

  constructor(@Inject(JOB_PUBLISHER) private readonly jobs: IQueueJobPublisher) {}

  @Get('ping')
  ping() {
    return 'pong';
  }

  @Post('publish')
  async publish() {
    await this.jobs.publish(contractOf(PublishController.queue), { id: randomUUID(), data: { n: 1, parsed: true } });
  }
}

export const startApp = async (providers: Provider[] = [], options: Partial<IJobsOptions> = {}, isAsync = false) => {
  const logger = new Entries();
  const resolved: IJobsOptions = { backend: technology.direct(), prefix: 'jobs', ...options };

  @Module({ providers: [{ provide: LOGGER, useValue: logger }], exports: [LOGGER] })
  class LogModule {}

  @Module({
    imports: [
      LogModule,
      HttpErrorsModule.forRoot(),
      HealthModule.forRoot(),
      isAsync ? JobsModule.forRootAsync({ useFactory: async () => resolved }) : JobsModule.forRoot(resolved),
    ],
    controllers: [PublishController],
    providers,
  })
  class AppModule {}

  const app: INestApplication = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= app.close());
  closers.push(close);
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  const jobs = app.get<IQueueJobPublisher>(JOB_PUBLISHER);
  return {
    logger,
    jobs,
    close,
    request: (path: string, method = 'GET') => fetch(`${url}${path}`, { method, signal: AbortSignal.timeout(10_000) }),
    ready: async () => (await fetch(`${url}/health/ready`)).status,
    /** Publishes once the connection is open. */
    publish: (queue: string, id: string = randomUUID(), retry?: Parameters<IQueueJobPublisher['publish']>[2], data: object = { n: 1 }) =>
      // More than the default second: the first job of a queue of PostgreSQL creates its sequence, which is slow
      // when all the tests run at once.
      vi.waitFor(() => jobs.publish(contractOf(queue), { id, data: data as { n: number; parsed: boolean } }, retry), { timeout: 4_000 }),
  };
};

const openQueue = (name: string, prefix = 'jobs') => {
  const queue = technology.openQueue(name, prefix);
  closers.push(() => queue.close());
  return queue;
};

export const timed = async (action: Promise<unknown>) => {
  const startedAt = performance.now();
  const error = await action.then(
    () => undefined,
    (reason: unknown) => reason as Error & { code?: string },
  );
  return { error, ms: performance.now() - startedAt };
};

export const waitFor = <T>(check: () => T | Promise<T>, timeout = 10_000) => vi.waitFor(check, { timeout, interval: 50 });

describe('running a job', () => {
  it('should give the output of the schema, and log the run with its id as the correlation id', async () => {
    const runs: IJobRun[] = [];
    @QueueJob({ queue: 'typed', schema: note })
    class Typed implements IJobHandler<{ n: number }> {
      async run(job: IJobRun<{ n: number }>): Promise<void> {
        runs.push(job);
        expect(currentExecutionContext()).toMatchObject({ correlationId: job.id });
      }
    }
    const { publish, logger } = await startApp([Typed]);
    const id = randomUUID();

    await publish('typed', id);
    await waitFor(() => expect(logger.of('Job completed')).toHaveLength(1));

    expect(runs).toStrictEqual([{ id, data: { n: 1, parsed: true } }]);
    expect(logger.of('Job completed')).toStrictEqual([
      { level: 'info', message: 'Job completed', fields: { queue: 'typed', id, attempt: 1, durationMs: expect.any(Number) }, correlationId: id },
    ]);
  });

  it('should give the same UUID in each delivery to a job whose id is not one', async () => {
    const ids: string[] = [];
    const job = jobOf({}, async ({ id }) => {
      ids.push(id);
      throw new Error('boom');
    });
    await startApp([job.provider]);

    await openQueue(job.queue).add('note', {}, { jobId: 'not-a-uuid', attempts: 2 });
    await waitFor(() => expect(ids).toHaveLength(2));

    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(ids[1]).toBe(ids[0]);
  });

  it.each([
    ['the default', undefined, 3],
    ['its own option', { attempts: 2 }, 2],
  ])('should retry a failed job with %s, and keep it when no attempts are left', async (_name, own, attempts) => {
    const ids: string[] = [];
    const job = jobOf({}, async ({ id }) => {
      ids.push(id);
      throw new Error('boom');
    });
    // The default attempts, with a short wait.
    const { publish, logger } = await startApp([job.provider], { retry: { attempts: 3, backoff: { type: 'fixed', delay: 10 } } });
    const id = randomUUID();

    await publish(job.queue, id, own);
    const queue = openQueue(job.queue);
    await waitFor(async () => expect(await queue.getJobState(id)).toBe('failed'));

    expect(ids).toStrictEqual(Array(attempts).fill(id));
    expect(await queue.getFailed()).toMatchObject([{ id, attemptsMade: attempts, failedReason: 'boom' }]);
    expect(logger.of('Job failed').map(({ level, fields, correlationId }) => [level, fields?.['attempt'], correlationId])).toStrictEqual(
      Array.from({ length: attempts }, (_, index) => ['error', index + 1, id]),
    );
  });

  it('should enqueue with 3 attempts and an exponential wait of 1 second by default', async () => {
    const { publish } = await startApp();
    const queue = openQueue(queueName());
    const id = randomUUID();

    await publish(queue.name, id);

    expect((await queue.getJob(id))?.opts).toMatchObject({ attempts: 3, backoff: { type: 'exponential', delay: 1_000 } });
  });

  it('should fail a job whose data does not match the schema in its first attempt', async () => {
    const run = vi.fn(async () => {});
    const job = jobOf({ schema: note }, run);
    const { publish, logger } = await startApp([job.provider]);
    const id = randomUUID();

    await publish(job.queue, id, undefined, { n: 'private' });
    const queue = openQueue(job.queue);
    await waitFor(async () => expect(await queue.getJobState(id)).toBe('failed'));

    expect(run).not.toHaveBeenCalled();
    expect(await queue.getFailed()).toMatchObject([
      { attemptsMade: 1, failedReason: 'The data of the job note does not match its contract' },
    ]);
    expect(logger.of('Job failed')).toMatchObject([{ fields: { error: { code: 'INVALID_JOB_DATA' } } }]);
  });

  it('should name the fields that do not match in the failed job, without their values', async () => {
    const issues = [{ message: 'private', path: ['lines', { key: 0 }, 'n'] }, { message: 'private', path: ['title'] }, { message: 'private' }];
    const schema = { '~standard': { version: 1, vendor: 'test', validate: () => ({ issues }) } } as IStandardSchemaV1;
    const job = jobOf({ schema });
    const { publish } = await startApp([job.provider]);
    const id = randomUUID();

    await publish(job.queue, id);
    const queue = openQueue(job.queue);
    await waitFor(async () => expect(await queue.getJobState(id)).toBe('failed'));

    expect(await queue.getFailed()).toMatchObject([
      { attemptsMade: 1, failedReason: 'The data of the job note does not match its contract: lines.0.n, title' },
    ]);
  });

  it('should not retry a job whose handler rejects its data', async () => {
    const job = jobOf({}, async () => {
      throw new InvalidJobDataException('note', []);
    });
    const { publish } = await startApp([job.provider]);
    const id = randomUUID();

    await publish(job.queue, id);
    const queue = openQueue(job.queue);
    await waitFor(async () => expect(await queue.getJobState(id)).toBe('failed'));

    expect(await queue.getFailed()).toMatchObject([{ attemptsMade: 1 }]);
  });

  it('should log a job that stalled, and run it again', async () => {
    const job = jobOf({});
    const queue = openQueue(job.queue);
    const id = randomUUID();
    await queue.add('note', {}, { jobId: id });
    await technology.takeAndDie(job.queue, id);
    await sleep(200);

    const { logger } = await startApp([job.provider]);
    await waitFor(() => expect(logger.of('Job completed')).toHaveLength(1));

    expect(logger.of('Job stalled')).toMatchObject([{ level: 'warn', fields: { queue: job.queue, id } }]);
  });

  it('should log a job that fails because it stalled too many times', async () => {
    const run = vi.fn(async () => {});
    const job = jobOf({}, run);
    const queue = openQueue(job.queue);
    const id = randomUUID();
    await queue.add('note', {}, { jobId: id });
    await technology.takeAndDie(job.queue, id, true);
    await sleep(200);

    const { logger } = await startApp([job.provider]);
    await waitFor(() => expect(logger.of('Job failed')).toHaveLength(1));

    expect(logger.of('Job failed')).toMatchObject([{ level: 'error', fields: { queue: job.queue, id } }]);
    expect(run).not.toHaveBeenCalled();
  });

  it('should keep only the finished jobs of the options', async () => {
    const job = jobOf({}, async ({ data }) => {
      if ((data as { n: number }).n % 2) throw new Error('boom');
    });
    const { publish } = await startApp([job.provider], { keep: { completed: 1, failed: 2 } });
    const queue = openQueue(job.queue);

    for (let n = 0; n < 8; n += 1) await publish(job.queue, randomUUID(), { attempts: 1 }, { n });
    await waitFor(async () => expect(await queue.getJobCounts('waiting', 'active')).toStrictEqual({ waiting: 0, active: 0 }));

    expect(await queue.getJobCounts('completed', 'failed')).toStrictEqual({ completed: 1, failed: 2 });
  });
});

describe('the start', () => {
  it('should start again a job whose worker failed to be ready', async () => {
    const failing = vi.spyOn(Worker.prototype, 'waitUntilReady').mockRejectedValueOnce(new Error('boom'));
    closers.push(async () => failing.mockRestore());
    const job = jobOf({});

    const { publish, logger } = await startApp([job.provider]);
    await publish(job.queue);

    await waitFor(() => expect(logger.of('Job completed')).toHaveLength(1));
    await expect(failing.mock.results[0]!.value).rejects.toThrow('boom');
  });

  const start = (...providers: Provider[]) => startApp(providers).then(() => undefined);

  it('should refuse two jobs for the same queue', async () => {
    const first = jobOf({});
    const second = jobOf({}, undefined, first.queue);

    await expect(start(first.provider, second.provider)).rejects.toThrow(`Two jobs for the queue "${first.queue}"`);
  });

  it.each([
    ['a pattern that is not valid', { schedule: { pattern: 'never' } }, /schedule is not valid/],
    ['an empty pattern', { schedule: { pattern: '' } }, /schedule is not valid/],
    ['a time zone that does not exist', { schedule: { pattern: NEVER_NOW, tz: 'Mars/Base' } }, /schedule is not valid/],
    ['a maxSilenceMs that never passes', { schedule: { pattern: NEVER_NOW, maxSilenceMs: Number.NaN } }, /maxSilenceMs/],
    ['no concurrency', { concurrency: 0 }, /concurrency/],
  ])('should refuse %s', async (_name, options, message) => {
    await expect(start(jobOf(options).provider)).rejects.toThrow(message);
  });

  it('should refuse the name of a queue that BullMQ rejects', async () => {
    await expect(start(jobOf({}, undefined, 'a:b').provider)).rejects.toThrow('the name of a queue');
  });

  it('should refuse a handler that is not a singleton', async () => {
    @Injectable({ scope: Scope.TRANSIENT })
    @QueueJob({ queue: queueName() })
    class Transient implements IJobHandler {
      async run(): Promise<void> {}
    }

    await expect(start(Transient)).rejects.toThrow('Transient cannot be a job handler: it is transient');
  });

  it.each([0, 300])('should refuse a watched schedule of a factory, also one that takes %i ms', async (ms) => {
    const { provider } = jobOf({ schedule: { pattern: NEVER_NOW, maxSilenceMs: 1_000 } });

    const useFactory = async () => {
      if (ms) await sleep(ms);
      return new provider() as unknown;
    };

    await expect(start({ provide: 'JOB', useFactory })).rejects.toThrow('cannot come from useFactory');
  });

  it.each<[string, Partial<IJobsOptions>]>([
    ['backend.type must be', { backend: { type: 'other' } as unknown as IJobsOptions['backend'] }],
    ['prefix must not be empty', { prefix: '' }],
    ['retry.attempts', { retry: { attempts: 0, backoff: { type: 'fixed', delay: 1 } } }],
    ['shutdownTimeoutMs', { shutdownTimeoutMs: Number.POSITIVE_INFINITY }],
  ])('should refuse options, saying "%s"', async (message, options) => {
    const { error } = await timed(startApp([], options));

    expect(error?.message).toContain(message);
    expect(error?.message).not.toContain(PASSWORD);
    // The same with the options of a factory.
    expect((await timed(startApp([], options, true))).error?.message).toContain(message);
  });

  it('should run the jobs with the options of a factory', async () => {
    const job = jobOf({});
    const { publish, logger } = await startApp([job.provider], {}, true);

    await publish(job.queue);

    await waitFor(() => expect(logger.of('Job completed')).toHaveLength(1));
  });
});

describe('schedules', () => {
  it('should enqueue each run once with two replicas', async () => {
    const runs: string[] = [];
    const job = jobOf({ schedule: { pattern: EVERY_SECOND, tz: 'UTC' } }, async ({ id }) => void runs.push(id));
    const apps = await Promise.all([startApp([job.provider]), startApp([job.provider])]);

    await waitFor(() => expect(runs.length).toBeGreaterThanOrEqual(3));
    await Promise.all(apps.map(({ close }) => close()));

    const queue = openQueue(job.queue);
    const completed = await queue.getCompleted();
    expect(new Set(runs).size).toBe(runs.length);
    expect(completed).toHaveLength(runs.length);
    expect(await queue.getJobSchedulers()).toHaveLength(1);
    expect(await queue.getDelayedCount()).toBe(1);
  }, 20_000);

  it('should not overlap a slow run with the next one, with two replicas', async () => {
    let running = 0;
    const seen: number[] = [];
    const job = jobOf({ concurrency: 5, schedule: { pattern: EVERY_SECOND } }, async () => {
      seen.push(++running);
      await sleep(1_700);
      running -= 1;
    });
    await Promise.all([startApp([job.provider]), startApp([job.provider])]);

    await waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(3), 15_000);

    expect(Math.max(...seen)).toBe(1);
  }, 30_000);
});

describe('publishing', () => {
  it('should reach the application of another prefix', async () => {
    const { jobs, publish } = await startApp();
    const queue = openQueue(queueName(), 'worker');
    await publish(queueName());
    const id = randomUUID();

    await jobs.publish({ ...contractOf(queue.name), prefix: 'worker' }, { id, data: { n: 1, parsed: true } });

    expect(await queue.getJob(id)).toMatchObject({ name: 'note', data: { n: 1, parsed: true } });
  });

  it('should enqueue a job once for the same id', async () => {
    const { publish } = await startApp();
    const queue = openQueue(queueName());
    const id = randomUUID();

    await publish(queue.name, id);
    await publish(queue.name, id);

    expect(await queue.getWaitingCount()).toBe(1);
  });

  it(`should start with ${technology.name} down, fail at once with 503, and publish when it is back`, async () => {
    const proxy = await Proxy.start();
    proxy.cut();
    const { jobs, request, publish, logger } = await startApp([], { backend: proxy.connection });
    PublishController.queue = queueName();

    const { error, ms } = await timed(jobs.publish(contractOf(PublishController.queue), { id: randomUUID(), data: { n: 1, parsed: true } }));
    expect(error).toMatchObject({ code: 'JOB_NOT_PUBLISHED' });
    expect(ms).toBeLessThan(100);
    expect((await request('/publish', 'POST')).status).toBe(503);

    proxy.up = true;
    await publish(PublishController.queue);
    expect((await request('/publish', 'POST')).status).toBe(201);
    expect(logger.of(technology.logError).length).toBeLessThanOrEqual(1);
  });

  it('should publish again after an outage, also in a queue that it used before', async () => {
    const proxy = await Proxy.start();
    const { publish, request } = await startApp([], { backend: proxy.connection });
    const queue = openQueue(queueName());
    PublishController.queue = queue.name;
    await publish(queue.name);

    proxy.cut();
    await waitFor(async () => expect((await request('/publish', 'POST')).status).toBe(503));
    proxy.up = true;
    await publish(queue.name);

    expect(await queue.getWaitingCount()).toBe(2);
  });

  it.each([
    ['a queue that it used before', true],
    ['a new queue', false],
  ])(`should fail within its limit with a ${technology.name} that stops answering, in %s`, async (_name, used) => {
    const proxy = await Proxy.start();
    const { publish, request } = await startApp([], { backend: proxy.connection });
    const queue = openQueue(queueName());
    PublishController.queue = queue.name;
    await publish(used ? queue.name : queueName());

    proxy.silence();
    const startedAt = performance.now();
    expect((await request('/publish', 'POST')).status).toBe(503);
    expect(performance.now() - startedAt).toBeLessThan(2_500);

    proxy.answer();
    await waitFor(async () => expect((await request('/publish', 'POST')).status).toBe(201));
  }, 20_000);

  it(`should fail at once with a ${technology.name} that accepted the connection and never answered`, async () => {
    const proxy = await Proxy.start();
    proxy.silence();
    const { request } = await startApp([], { backend: proxy.connection });

    const { ms } = await timed(request('/publish', 'POST').then(({ status }) => expect(status).toBe(503)));

    expect(ms).toBeLessThan(500);
  });
});

describe('the shutdown', () => {
  it.each([
    [`with ${technology.name}`, () => {}, 'completed'],
    [`after losing ${technology.name}`, (proxy: Proxy) => proxy.cut(), 'active'],
    [`with a ${technology.name} that stops answering`, (proxy: Proxy) => proxy.silence(), 'active'],
  ])('should let the running job finish, %s', async (_name, breakServer, state) => {
    const proxy = await Proxy.start();
    let release = () => {};
    let finished = false;
    const job = jobOf({}, async () => {
      await new Promise<void>((resolve) => (release = resolve));
      finished = true;
    });
    const { publish, close } = await startApp([job.provider], { backend: proxy.connection, shutdownTimeoutMs: 500 });
    const queue = openQueue(job.queue);
    const [id, next] = [randomUUID(), randomUUID()];
    await publish(job.queue, id);
    await publish(job.queue, next);
    await waitFor(async () => expect(await queue.getJobState(id)).toBe('active'));
    await sleep(100);

    breakServer(proxy);
    let closed = false;
    const closing = close().then(() => (closed = true));
    // Longer than shutdownTimeoutMs, which does not limit the job.
    await sleep(1_000);
    expect(closed).toBe(false);
    release();
    const { ms } = await timed(closing);

    expect(finished).toBe(true);
    expect(ms).toBeLessThan(3_000);
    expect(await queue.getJobState(id)).toBe(state);
    expect(await queue.getJobState(next)).toBe('waiting');
    await waitFor(() => expect(proxy.open).toBe(0));
  }, 20_000);

  it.each([
    ['down', (proxy: Proxy) => proxy.cut()],
    ['silent', (proxy: Proxy) => proxy.silence()],
  ])(`should close an application that started with ${technology.name} %s`, async (_name, breakServer) => {
    const proxy = await Proxy.start();
    breakServer(proxy);
    const { close } = await startApp([jobOf({ schedule: { pattern: EVERY_SECOND } }).provider], { backend: proxy.connection });

    expect((await timed(close())).ms).toBeLessThan(1_000);
    await waitFor(() => expect(proxy.open).toBe(0));
  });

  it('should not wait for a server that was lost while the jobs were idle', async () => {
    const proxy = await Proxy.start();
    const job = jobOf({});
    // With the default timeout, which is longer than the limit below.
    const { publish, close, logger } = await startApp([job.provider], { backend: proxy.connection });
    await publish(job.queue);
    await waitFor(() => expect(logger.of('Job completed')).toHaveLength(1));

    proxy.cut();

    expect((await timed(close())).ms).toBeLessThan(2_000);
  });
});

describe('the connections', () => {
  it('should close when a test replaces the publisher', async () => {
    const proxy = await Proxy.start();
    const testing = await Test.createTestingModule({ imports: [JobsModule.forRoot({ backend: proxy.connection, prefix: 'jobs' })] })
      .overrideProvider(JOB_PUBLISHER)
      .useValue(new InMemoryJobPublisher())
      .compile();
    await testing.init();
    await waitFor(() => expect(proxy.open).toBe(1));

    await testing.close();

    await waitFor(() => expect(proxy.open).toBe(0));
  });

  it('should start many jobs without a warning of Node.js', async () => {
    const warnings: Error[] = [];
    const onWarning = (warning: Error) => warnings.push(warning);
    process.on('warning', onWarning);
    closers.push(async () => process.off('warning', onWarning));
    const jobs = Array.from({ length: 15 }, () => jobOf({}));

    const { publish, logger } = await startApp(jobs.map(({ provider }) => provider));
    await Promise.all(jobs.map(({ queue }) => publish(queue)));
    await waitFor(() => expect(logger.of('Job completed')).toHaveLength(15));

    expect(warnings).toStrictEqual([]);
  });
});

describe('the health', () => {
  it(`should listen while ${technology.name} is down, and start the jobs when it is back`, async () => {
    const proxy = await Proxy.start();
    proxy.cut();
    const runs = vi.fn(async () => {});
    const job = jobOf({ schedule: { pattern: EVERY_SECOND } }, runs);
    const { request, ready } = await startApp([job.provider, JobsHealthIndicator], { backend: proxy.connection });

    expect((await request('/health/live')).status).toBe(200);
    expect(await ready()).toBe(503);

    proxy.up = true;
    await waitFor(async () => expect(await ready()).toBe(200));
    await waitFor(() => expect(runs).toHaveBeenCalled());

    proxy.cut();
    await waitFor(async () => expect(await ready()).toBe(503));
  }, 20_000);

  it(`should not depend on ${technology.name} without the indicator`, async () => {
    const proxy = await Proxy.start();
    proxy.cut();
    const { ready } = await startApp([], { backend: proxy.connection });

    expect(await ready()).toBe(200);
  });

  it('should fail in every replica when the runs of a watched schedule fail, and recover after a good one', async () => {
    let isBroken = true;
    const job = jobOf({ schedule: { pattern: EVERY_SECOND, maxSilenceMs: 2_500 } }, async () => {
      if (isBroken) throw new Error('boom');
    });
    const retry = { attempts: 1, backoff: { type: 'fixed', delay: 1 } } as const;
    const apps = await Promise.all([startApp([job.provider], { retry }), startApp([job.provider], { retry })]);
    const [first] = apps;
    const all = () => Promise.all(apps.map(({ ready }) => ready()));

    await waitFor(() => expect(first!.logger.all.concat(apps[1]!.logger.all).some(({ message }) => message === 'Job failed')).toBe(true));
    expect(await all()).toStrictEqual([200, 200]);
    await waitFor(async () => expect(await all()).toStrictEqual([503, 503]));
    expect(first!.logger.of('Health check failed').at(-1)?.fields).toMatchObject({
      indicator: 'schedules',
      details: { schedules: [{ queue: job.queue, lastGoodRun: null }] },
    });

    isBroken = false;
    await waitFor(async () => expect(await all()).toStrictEqual([200, 200]));
    isBroken = true;
    await waitFor(async () => expect(await all()).toStrictEqual([503, 503]));
    expect(first!.logger.of('Health check failed').at(-1)?.fields).toMatchObject({
      details: { schedules: [{ queue: job.queue, lastGoodRun: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) }] },
    });
  }, 40_000);

  it('should fail when a run of a watched schedule never ends', async () => {
    let release = () => {};
    const job = jobOf({ schedule: { pattern: EVERY_SECOND, maxSilenceMs: 1_500 } }, () => new Promise((resolve) => (release = resolve)));
    const { ready } = await startApp([job.provider]);

    await waitFor(async () => expect(await ready()).toBe(200));
    await waitFor(async () => expect(await ready()).toBe(503));

    release();
    await waitFor(async () => expect(await ready()).toBe(200));
    release();
    // The next run may have started before the shutdown.
    const releasing = setInterval(() => release(), 50);
    closers.unshift(async () => clearInterval(releasing));
  }, 20_000);

  it('should not start the time again after a restart', async () => {
    const job = jobOf({ schedule: { pattern: NEVER_NOW, maxSilenceMs: 1_500 } });
    const before = await startApp([job.provider]);
    await waitFor(async () => expect(await technology.hasSince(job.queue)).toBe(true));
    await waitFor(async () => expect(await before.ready()).toBe(200));
    await before.close();
    await sleep(1_600);

    const { ready } = await startApp([job.provider]);

    await waitFor(async () => expect(await ready()).toBe(503));
  }, 20_000);

  it('should count the good runs of the time that a schedule was not watched', async () => {
    const queue = queueName();
    const pattern = EVERY_SECOND;
    await technology.setDates(queue, 1, 1);
    const unwatched = await startApp([jobOf({ schedule: { pattern } }, undefined, queue).provider]);
    await waitFor(() => expect(unwatched.logger.of('Job completed')).toHaveLength(1));
    await unwatched.close();

    const { ready } = await startApp([jobOf({ schedule: { pattern: NEVER_NOW, maxSilenceMs: 60_000 } }, undefined, queue).provider]);

    await waitFor(async () => expect(await ready()).toBe(200), 2_000);
  });

  it('should not watch a schedule without maxSilenceMs', async () => {
    const failing = vi.fn(async () => {
      throw new Error('boom');
    });
    const job = jobOf({ schedule: { pattern: EVERY_SECOND } }, failing);
    const { ready, request } = await startApp([job.provider]);

    await waitFor(() => expect(failing).toHaveBeenCalled());

    expect(await ready()).toBe(200);
    expect(await (await request('/health/ready')).json()).not.toHaveProperty('indicators.schedules');
  });
});

describe(`the URL of ${technology.name}`, () => {
  it('should be in no log nor error', async () => {
    const proxy = await Proxy.start();
    const wrong = technology.wrongPassword(proxy.connection);
    const { jobs, logger } = await startApp([jobOf({}).provider], { backend: wrong });

    await waitFor(() => expect(logger.of(technology.logError).length).toBeGreaterThan(0));
    const { error } = await timed(jobs.publish(contractOf(queueName()), { id: randomUUID(), data: { n: 1, parsed: true } }));
    proxy.cut();
    await sleep(300);

    const seen = [error, error?.cause, ...logger.all.flatMap(({ fields }) => Object.values(fields ?? {}))];
    const text = seen.map((value) => (value instanceof Error ? `${value.stack} ${JSON.stringify({ ...value })}` : JSON.stringify(value))).join('\n');
    expect(text).not.toContain('wrong-password');
    expect(text).not.toContain(technology.scheme);
    expect(logger.of(technology.logError).every(({ fields }) => !('command' in (fields?.['error'] as object)))).toBe(true);
  });
});

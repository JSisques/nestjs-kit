import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import type { IStandardSchemaV1 } from '@jsisques/ddd-kit/application';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createPostgresBackend, PostgresConnection, Queue, runMigrations, Worker } from 'bullmq';
import { describe, expect, it } from 'vitest';

import { PASSWORD, useTechnology, type Backend } from './technology.fixture.js';

let container: StartedPostgreSqlContainer;
/** To look at the tables, and change them, without the module. */
const admins = new Map<string, PostgresConnection>();

const urlOf = (host: string, port: number) => `postgres://test:${PASSWORD}@${host}:${port}/test`;
const url = () => urlOf(container.getHost(), container.getPort());
const connectionOf = (schema: string) => ({ connectionString: url(), schema });

const adminOf = (schema: string) => {
  let admin = admins.get(schema);
  if (!admin) {
    admin = new PostgresConnection(connectionOf(schema));
    admins.set(schema, admin);
  }
  return admin;
};

const migrate = async (schema: string) => {
  const client = await adminOf(schema).pool.connect();
  try {
    await runMigrations(client, schema);
  } finally {
    client.release();
  }
};

const query = (text: string, values?: readonly unknown[], schema = 'jobs') => adminOf(schema).pool.query(text, values);

const openQueue = (name: string, prefix: string) => new Queue(name, { connection: connectionOf(prefix) }, createPostgresBackend) as unknown as Queue;

useTechnology({
  name: 'PostgreSQL',
  logError: 'PostgreSQL error',
  scheme: 'postgres://',
  start: async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').withPassword(PASSWORD).start();
    await migrate('jobs');
    await migrate('worker');
  },
  stop: async () => {
    await Promise.all([...admins.values()].map((admin) => admin.close()));
    await container?.stop();
  },
  server: () => ({ host: container.getHost(), port: container.getPort() }),
  direct: () => ({ type: 'postgres', url: url() }),
  through: (port) => ({ type: 'postgres', url: urlOf('127.0.0.1', port) }),
  wrongPassword: (backend) => {
    const { url: right } = backend as { url: string };
    return { ...backend, url: right.replace(PASSWORD, 'wrong-password') } as Backend;
  },
  openQueue,
  takeAndDie: async (queue, id, tooOften) => {
    const dead = new Worker(queue, null, { connection: connectionOf('jobs'), lockDuration: 100 }, createPostgresBackend);
    await dead.getNextJob('dead');
    await dead.close(true);
    // Seen as active by an earlier check, as the next one asks for.
    await query('UPDATE job SET stalled_marked = true, stalled_count = $3 WHERE queue = $1 AND id = $2', [queue, id, tooOften ? 1 : 0]);
  },
  hasSince: async (queue) => (await query("SELECT 1 FROM meta WHERE queue = $1 AND field = 'kit:since'", [queue])).rows.length > 0,
  setDates: async (queue, since, finished) => {
    await query("INSERT INTO meta (queue, field, value) VALUES ($1, 'kit:since', $2), ($1, 'kit:finished', $3)", [
      queue,
      String(since),
      String(finished),
    ]);
  },
}, 'ioredis');

const { startApp, timed, waitFor, jobOf, queueName, Proxy, PublishController, EVERY_SECOND, closers } = await import('./jobs.suite.fixture.js');
const { JobsHealthIndicator, JobsModule } = await import('./index.js');

describe('the options of PostgreSQL', () => {
  const pool = { type: 'postgres', query: () => {} } as Backend;

  it.each<[string, Partial<Parameters<typeof startApp>[1]>]>([
    ['backend.url must be', { backend: { type: 'postgres', url: `http://test:${PASSWORD}@postgres:5432/test` } }],
    ['backend.url must be', { backend: { type: 'postgres', url: PASSWORD } }],
    ['must not have "options"', { backend: { type: 'postgres', url: `postgres://test:${PASSWORD}@postgres/test?options=-c%20a%3Db` } }],
    ['not a pool', { backend: pool }],
    ['prefix must be a name of a schema', { prefix: 'my-app' }],
    ['prefix must be a name of a schema', { prefix: '1app' }],
    ['prefix must be a name of a schema', { prefix: 'a'.repeat(64) }],
  ])('should refuse options, saying "%s"', async (message, options) => {
    const { error } = await timed(startApp([], options));

    expect(error?.message).toContain(message);
    expect(error?.message).not.toContain(PASSWORD);
    // The same with the options of a factory.
    expect((await timed(startApp([], options, true))).error?.message).toContain(message);
  });

  it('should take the parts of a connection in place of a URL, and the longest name of a schema', async () => {
    const prefix = `A_$${'b'.repeat(60)}`;
    await migrate(prefix);
    const backend = { type: 'postgres', host: container.getHost(), port: container.getPort(), user: 'test', password: PASSWORD, database: 'test', max: 2 } as const;
    const { publish } = await startApp([], { backend, prefix });
    const queue = openQueue(queueName(), prefix);
    closers.push(() => queue.close());

    await publish(queue.name);

    expect(await queue.getWaitingCount()).toBe(1);
  });

  it('should refuse a pool with forRoot', () => {
    expect(() => JobsModule.forRoot({ backend: pool, prefix: 'jobs' })).toThrow('not a pool or a client');
  });
});

const anything: IStandardSchemaV1 = { '~standard': { version: 1, vendor: 'test', validate: (value) => ({ value }) } };

describe('a schema without migrations', () => {
  it('should let the application start, fail readiness and publishing, and work once they have run', async () => {
    const prefix = `later_${randomUUID().replaceAll('-', '')}`;
    const job = jobOf({ schedule: { pattern: EVERY_SECOND } });
    const { jobs, ready, publish, logger } = await startApp([job.provider, jobOf({}).provider, JobsHealthIndicator], { prefix });
    PublishController.queue = queueName();

    await sleep(2_500);
    expect(await ready()).toBe(503);
    const data = { n: 1, parsed: true };
    await expect(jobs.publish({ queue: PublishController.queue, name: 'note', data: anything }, { id: randomUUID(), data })).rejects.toMatchObject({
      code: 'JOB_NOT_PUBLISHED',
    });
    expect(logger.of('PostgreSQL error')).toHaveLength(1);
    expect((logger.of('PostgreSQL error')[0]!.fields?.['error'] as Error).message).toContain(prefix);

    await migrate(prefix);

    await waitFor(async () => expect(await ready()).toBe(200));
    await publish(PublishController.queue);
    await waitFor(() => expect(logger.of('Job completed').length).toBeGreaterThan(0));
  }, 30_000);
});

describe('an application that only publishes to another one', () => {
  it('should not need its own schema, and say once that it is missing', async () => {
    const { jobs, logger } = await startApp([], { prefix: `none_${randomUUID().replaceAll('-', '')}` });
    const queue = openQueue(queueName(), 'worker');
    closers.push(() => queue.close());

    for (let n = 0; n < 3; n += 1) {
      await jobs.publish({ prefix: 'worker', queue: queue.name, name: 'note', data: anything }, { id: randomUUID(), data: {} });
      await sleep(600);
    }

    expect(await queue.getWaitingCount()).toBe(3);
    expect(logger.of('PostgreSQL error')).toHaveLength(1);
  });

  it('should not go on connecting to its own schema', async () => {
    const proxy = await Proxy.start();
    const { logger } = await startApp([], { backend: proxy.connection, prefix: `none_${randomUUID().replaceAll('-', '')}` });
    await waitFor(() => expect(logger.of('PostgreSQL error')).toHaveLength(1));
    const { accepted } = proxy;

    await sleep(2_000);

    expect(proxy.accepted).toBe(accepted);
  });
});

describe('an outage of PostgreSQL', () => {
  const retry = { attempts: 1, backoff: { type: 'fixed', delay: 1 } } as const;

  it('should not crash when the connection is lost during its first check', async () => {
    const proxy = await Proxy.start();
    // Vitest fails the run for an error that nothing catches.
    proxy.cutAt = 'server_version_num';
    const { publish, logger } = await startApp([], { backend: proxy.connection });
    await waitFor(() => expect(proxy.up).toBe(false));
    await sleep(200);
    proxy.up = true;

    await publish(queueName());

    expect(logger.of('PostgreSQL error')).toHaveLength(1);
  });

  // Vitest fails the run for an error that nothing catches, as these did: BullMQ leaves its LISTEN client without a
  // listener for a moment.
  describe('when the server ends a connection', () => {
    const fields = ['SFATAL', 'VFATAL', 'C57P01', 'Mterminating connection due to administrator command'].join('\0') + '\0\0';
    const length = Buffer.alloc(4);
    length.writeInt32BE(fields.length + 4);
    const ended = Buffer.concat([Buffer.from('E'), length, Buffer.from(fields)]);

    it('should not crash if it was just opened', async () => {
      const proxy = await Proxy.start();
      const job = jobOf({});
      const { publish, logger } = await startApp([job.provider], { backend: proxy.connection });
      await publish(job.queue);
      await waitFor(() => expect(logger.of('Job completed')).toHaveLength(1));

      // Right after the message that says that it is ready, in the same packet.
      let count = 0;
      proxy.onAnswer = (data) => {
        if (!data.includes('server_version')) return undefined;
        count += 1;
        return Buffer.concat([data, ended]);
      };
      proxy.drop();
      await waitFor(() => expect(count).toBeGreaterThan(3));
      proxy.onAnswer = undefined;

      await publish(job.queue);
      await waitFor(() => expect(logger.of('Job completed')).toHaveLength(2));
    }, 20_000);

    it('should go on taking jobs if it had just begun to listen', async () => {
      const proxy = await Proxy.start();
      let count = 0;
      proxy.onAnswer = (data) => {
        if (count === 2 || !data.includes('LISTEN\0')) return undefined;
        count += 1;
        // After a wait that failed, BullMQ makes the next one of an hour.
        return count === 1 ? ended : Buffer.concat([data, ended]);
      };
      const job = jobOf({});
      const { publish, logger } = await startApp([job.provider], { backend: proxy.connection });
      await waitFor(() => expect(count).toBe(2));
      await sleep(1_000);

      await publish(job.queue);

      await waitFor(() => expect(logger.of('Job completed')).toHaveLength(1), 3_000);
    }, 20_000);

    it('should find a job that nothing announced, also after BullMQ could not ask for it', async () => {
      const proxy = await Proxy.start();
      const job = jobOf({});
      const queue = openQueue(job.queue, 'jobs');
      closers.push(() => queue.close());
      await queue.waitUntilReady();
      // What BullMQ sends to wait for a job: to listen, and then whether there is one and when the next one is due.
      const texts = ['LISTEN bullmq_jobs', 'claimable job right now', 'next_delay'];
      proxy.onSend = (data) => {
        if (texts.length === 0 || !data.includes(texts[0]!)) return undefined;
        // It is not listening yet, so it does not hear of this one.
        if (texts.length === 3) void queue.add('note', {});
        texts.shift();
        return ended;
      };

      const { logger } = await startApp([job.provider], { backend: proxy.connection });
      await waitFor(() => expect(texts).toHaveLength(0));

      await waitFor(() => expect(logger.of('Job completed')).toHaveLength(1), 15_000);
    }, 30_000);

    it('should go on with a schedule after BullMQ could not ask when its next run is', async () => {
      const proxy = await Proxy.start();
      let runs = 0;
      const job = jobOf({ schedule: { pattern: EVERY_SECOND } }, async () => void (runs += 1));
      await startApp([job.provider], { backend: proxy.connection });
      await waitFor(() => expect(runs).toBeGreaterThan(1));
      const texts = ['LISTEN bullmq_jobs', 'claimable job right now', 'next_delay'];
      proxy.onSend = (data) => {
        if (texts.length === 0 || !data.includes(texts[0]!)) return undefined;
        texts.shift();
        return ended;
      };
      proxy.drop();
      await waitFor(() => expect(texts).toHaveLength(0));
      const before = runs;

      await waitFor(() => expect(runs).toBeGreaterThan(before + 1), 15_000);
    }, 40_000);

    it('should not crash if the application was closing it', async () => {
      const proxy = await Proxy.start();
      const job = jobOf({});
      const { publish, logger, close } = await startApp([job.provider], { backend: proxy.connection });
      await publish(job.queue);
      await waitFor(() => expect(logger.of('Job completed')).toHaveLength(1));
      let count = 0;
      proxy.onSend = (data) => {
        // Terminate.
        if (!data.equals(Buffer.from([0x58, 0, 0, 0, 4]))) return undefined;
        count += 1;
        return ended;
      };

      await close();

      await waitFor(() => expect(count).toBeGreaterThan(1));
      await waitFor(() => expect(proxy.open).toBe(0));
    });
  });

  it('should not fail a job that finished well while its completion could not be stored', async () => {
    const proxy = await Proxy.start();
    let runs = 0;
    const job = jobOf({}, async () => {
      runs += 1;
      proxy.cut();
    });
    const { publish } = await startApp([job.provider], { backend: proxy.connection, retry });
    const queue = openQueue(job.queue, 'jobs');
    closers.push(() => queue.close());
    const id = randomUUID();

    await publish(job.queue, id);
    await waitFor(() => expect(runs).toBe(1));
    await sleep(1_500);
    expect(await queue.getJobState(id)).toBe('active');
    proxy.up = true;

    await waitFor(async () => expect(await queue.getJobState(id)).toBe('completed'));
    expect(runs).toBe(1);
  }, 30_000);

  it('should wait for a server that takes no writes, as one is during a failover', async () => {
    const setReadOnly = async (value: 'on' | 'off') => {
      await query(`BEGIN READ WRITE; ALTER DATABASE test SET default_transaction_read_only = ${value}; COMMIT`);
      // It is for the next sessions.
      await query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()');
    };
    let runs = 0;
    const job = jobOf({}, async () => {
      runs += 1;
      await setReadOnly('on');
    });
    const { publish } = await startApp([job.provider], { retry });
    closers.push(() => setReadOnly('off'));
    const queue = openQueue(job.queue, 'jobs');
    queue.on('error', () => {});
    closers.push(() => queue.close());
    const id = randomUUID();

    await publish(job.queue, id);
    await waitFor(() => expect(runs).toBe(1));
    await sleep(1_500);
    expect(await waitFor(() => queue.getJobState(id))).toBe('active');
    await setReadOnly('off');

    await waitFor(async () => expect(await queue.getJobState(id)).toBe('completed'));
    expect(runs).toBe(1);
  }, 30_000);

  it('should go on with a schedule whose next run could not be stored', async () => {
    const proxy = await Proxy.start();
    let runs = 0;
    const job = jobOf({ schedule: { pattern: EVERY_SECOND } }, async () => void (runs += 1));
    await startApp([job.provider], { backend: proxy.connection, retry });
    await waitFor(() => expect(runs).toBeGreaterThan(0));
    // A run that is taken stores the next one.
    proxy.cutAt = 'update_job_scheduler_next_millis';
    await waitFor(() => expect(proxy.up).toBe(false));
    await sleep(2_500);
    const before = runs;
    proxy.up = true;

    await waitFor(() => expect(runs).toBeGreaterThanOrEqual(before + 3), 15_000);
  }, 40_000);
});

describe('after the shutdown', () => {
  it.each(['jobs', 'worker'])('should refuse at once to publish to %s', async (prefix) => {
    const { jobs, close } = await startApp();
    const queue = openQueue(queueName(), prefix);
    closers.push(() => queue.close());
    await close();

    const { error, ms } = await timed(jobs.publish({ prefix, queue: queue.name, name: 'note', data: anything }, { id: randomUUID(), data: {} }));

    expect(error).toMatchObject({ code: 'JOB_NOT_PUBLISHED', cause: { message: 'PostgreSQL is not connected' } });
    expect(ms).toBeLessThan(100);
    expect(await queue.getWaitingCount()).toBe(0);
  });
});

describe('after the shutdown of a silent PostgreSQL', () => {
  it('should leave nothing that keeps the process alive', async () => {
    const proxy = await Proxy.start();
    let release = () => {};
    // A job that is running has its completion still to be stored, without an answer.
    const job = jobOf({ schedule: { pattern: EVERY_SECOND } }, () => new Promise((resolve) => (release = resolve)));
    const idle = jobOf({});
    const count = (type: string, all: string[]) => all.filter((one) => one === type).length;
    const before = process.getActiveResourcesInfo();
    const { close } = await startApp([job.provider, idle.provider], { backend: proxy.connection, shutdownTimeoutMs: 500 });
    const queue = openQueue(job.queue, 'jobs');
    await waitFor(async () => expect(await queue.getActiveCount()).toBe(1));
    await queue.close();

    proxy.silence();
    const closing = close();
    await sleep(100);
    release();
    await closing;

    await waitFor(() => expect(proxy.open).toBe(0));
    await sleep(1_000);
    // What is referenced, which leaves out the timers that do not keep a process alive.
    const after = process.getActiveResourcesInfo();
    expect(after.filter((type) => count(type, after) > count(type, before))).toStrictEqual([]);
  }, 30_000);
});

it('should need no ioredis', async () => {
  // The whole file runs without it.
  const { createRequire } = await import('node:module');

  expect(() => createRequire(import.meta.resolve('bullmq'))('ioredis')).toThrow(`Cannot find module 'ioredis'`);
});

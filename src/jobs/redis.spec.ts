import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Queue, Worker, type RedisOptions } from 'bullmq';
import { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';

import { JobsModule } from './index.js';
import { PASSWORD, useTechnology, type Backend } from './technology.fixture.js';

let container: StartedRedisContainer;
let client: Redis;

const urlOf = (host: string, port: number) => `redis://:${PASSWORD}@${host}:${port}`;
const direct = (): RedisOptions => ({ url: urlOf(container.getHost(), container.getMappedPort(6379)) });

useTechnology({
  name: 'Redis',
  logError: 'Redis error',
  scheme: 'redis://',
  start: async () => {
    container = await new RedisContainer('redis:8-alpine').withPassword(PASSWORD).start();
    client = new Redis(direct().url!);
  },
  stop: async () => {
    client?.disconnect();
    await container?.stop();
  },
  server: () => ({ host: container.getHost(), port: container.getMappedPort(6379) }),
  direct: () => ({ type: 'redis', ...direct() }),
  through: (port) => ({ type: 'redis', url: urlOf('127.0.0.1', port), retryStrategy: () => 100 }),
  wrongPassword: (backend) => {
    const { url } = backend as RedisOptions;
    return { ...backend, url: url!.replace(PASSWORD, 'wrong-password') } as Backend;
  },
  openQueue: (name, prefix) => new Queue(name, { connection: direct(), prefix }),
  takeAndDie: async (queue, id, tooOften) => {
    // Its lock is gone when the next replica looks.
    const dead = new Worker(queue, null, { connection: direct(), prefix: 'jobs', lockDuration: 100 });
    await dead.getNextJob('dead');
    await dead.close(true);
    if (tooOften) await client.hset(`jobs:${queue}:${id}`, { stc: 1 });
    await client.sadd(`jobs:${queue}:stalled`, id);
  },
  hasSince: async (queue) => (await client.hget('jobs:schedules', `${queue}:since`)) !== null,
  setDates: async (queue, since, finished) => {
    await client.hset('jobs:schedules', { [`${queue}:since`]: since, [`${queue}:finished`]: finished });
  },
}, 'pg');

const { startApp, timed } = await import('./jobs.suite.fixture.js');

describe('the options of Redis', () => {
  it.each<[string, Backend]>([
    ['backend.url must be', { type: 'redis', url: `http://:${PASSWORD}@redis:6379` }],
    ['backend.url must be', { type: 'redis', url: PASSWORD }],
    ['use prefix', { type: 'redis', keyPrefix: 'a' }],
  ])('should refuse options, saying "%s"', async (message, backend) => {
    const { error } = await timed(startApp([], { backend }));

    expect(error?.message).toContain(message);
    expect(error?.message).not.toContain(PASSWORD);
    // The same with the options of a factory.
    expect((await timed(startApp([], { backend }, true))).error?.message).toContain(message);
  });

  it('should refuse a client in place of its options', () => {
    const backend = { type: 'redis', duplicate: () => {} } as Backend;

    expect(() => JobsModule.forRoot({ backend, prefix: 'jobs' })).toThrow('not a client');
  });
});

it('should need no pg', async () => {
  // The whole file runs without it.
  const { createRequire } = await import('node:module');

  expect(() => createRequire(import.meta.resolve('bullmq'))('pg')).toThrow(`Cannot find module 'pg'`);
});

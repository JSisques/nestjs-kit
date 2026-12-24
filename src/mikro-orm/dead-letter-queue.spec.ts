import 'reflect-metadata';

import { generateIntegrationEvent, type IDeadLetterQueue } from '@jsisques/ddd-kit/application';
import { MikroORM, type Options } from '@mikro-orm/core';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  DEAD_LETTER_QUEUE,
  DeadLetterMessageEntity,
  MikroOrmPersistenceModule,
  MikroOrmUnitOfWork,
  UNIT_OF_WORK,
} from './index.js';

let container: StartedPostgreSqlContainer;
// A second ORM, with its own connections: it only sees what is committed.
let observer: MikroORM;
const apps: { close(): Promise<void> }[] = [];

const options = (overrides: Pick<Options, 'schema'> = {}) => ({
  driver: PostgreSqlDriver,
  clientUrl: container.getConnectionUri(),
  entities: [DeadLetterMessageEntity],
  ...overrides,
});

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18-alpine').start();
  observer = await MikroORM.init(options());
  await observer.schema.create();
}, 300_000);

afterAll(async () => {
  await observer?.close(true);
  await container?.stop();
});

beforeEach(async () => {
  await observer.em.fork().nativeDelete(DeadLetterMessageEntity, {});
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const start = async (overrides?: Pick<Options, 'schema'>) => {
  const app = await Test.createTestingModule({
    imports: [MikroOrmModule.forRoot(options(overrides)), MikroOrmPersistenceModule.forRoot()],
  }).compile();
  apps.push(app);
  await app.init();
  return {
    queue: app.get<IDeadLetterQueue>(DEAD_LETTER_QUEUE),
    unitOfWork: app.get<MikroOrmUnitOfWork>(UNIT_OF_WORK),
  };
};

const event = (n: number, payload: unknown = { n }) =>
  generateIntegrationEvent({ name: 'order.placed', occurredAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)), payload });

const stored = async (queue: IDeadLetterQueue, lastError: unknown) => {
  await queue.record({ event: event(1), lastError, attempts: 1 });
  return (await queue.readAll()).at(-1)?.lastError;
};

describe('MikroOrmDeadLetterQueue', () => {
  it('should give back every field of an entry', async () => {
    const { queue } = await start();
    const message = {
      ...event(1, { z: 'nul \u0000', a: [null, 1.5, true, '2026-01-01', "?'\\"] }),
      version: 3,
      causationId: 'c-1',
      tenantId: 't-1',
    };
    const lastError = Object.assign(new TypeError('broken \u0000'), { code: 'E_BROKEN' });
    const before = Date.now();

    await queue.record({ event: message, lastError, attempts: 3 });

    const [entry, ...rest] = await queue.readAll();
    expect(rest).toStrictEqual([]);
    expect(entry?.event).toStrictEqual(message);
    expect(Object.keys(entry?.event.payload as object)).toStrictEqual(['z', 'a']);
    expect(entry?.lastError).toStrictEqual({ name: 'TypeError', message: 'broken \u0000', stack: lastError.stack, code: 'E_BROKEN' });
    expect(entry?.attempts).toBe(3);
    expect(entry?.id).toBeTypeOf('string');
    expect(Math.abs((entry?.recordedAt.getTime() ?? 0) - before)).toBeLessThan(5_000);
  });

  it('should read in record order, and remove one entry, ignoring an unknown id', async () => {
    const { queue } = await start();
    for (let n = 0; n < 12; n += 1) await queue.record({ event: event(n), lastError: 'failed', attempts: 1 });
    const numbers = async () => (await queue.readAll()).map((entry) => (entry.event.payload as { n: number }).n);
    expect(await numbers()).toStrictEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

    await queue.remove((await queue.readAll())[1]?.id ?? '');
    await expect(queue.remove('unknown')).resolves.toBeUndefined();

    expect(await numbers()).toStrictEqual([0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('should reject a message without event or attempts, and store nothing', async () => {
    const { queue } = await start();

    await expect(queue.record({ event: undefined as never, lastError: 'x', attempts: 1 })).rejects.toBeInstanceOf(TypeError);
    await expect(queue.record({ event: event(1), lastError: 'x', attempts: 0 })).rejects.toBeInstanceOf(TypeError);

    expect(await queue.readAll()).toStrictEqual([]);
  });

  it('should join the running transaction', async () => {
    const { queue, unitOfWork } = await start();
    const seen = () => observer.em.fork({ disableContextResolution: true }).count(DeadLetterMessageEntity);

    await expect(
      unitOfWork.run(async () => {
        await queue.record({ event: event(1), lastError: 'x', attempts: 1 });
        expect(await seen()).toBe(0);
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(await queue.readAll()).toStrictEqual([]);
  });

  it('should keep the cause and the errors of an error, also with cycles', async () => {
    const { queue } = await start();
    const inner = new Error('inner');
    const cyclic = new AggregateError([inner, 'text', 1n], 'outer', { cause: inner });
    inner.cause = cyclic;

    expect(await stored(queue, cyclic)).toMatchObject({
      name: 'AggregateError',
      message: 'outer',
      cause: { message: 'inner', cause: 'AggregateError: outer' },
      errors: ['Error: inner', 'text', '1'],
    });
  });

  it('should record any value as the error', async () => {
    const { queue } = await start();
    const cycle: Record<string, unknown> = {};
    cycle['self'] = cycle;
    const bare = Object.assign(Object.create(null) as Record<string, unknown>, { n: 1n });

    expect(await stored(queue, 'text')).toBe('text');
    expect(await stored(queue, null)).toBeNull();
    expect(await stored(queue, { a: [1] })).toStrictEqual({ a: [1] });
    expect(await stored(queue, undefined)).toBe('undefined');
    expect(await stored(queue, 10n)).toBe('10');
    expect(await stored(queue, cycle)).toBe('[object Object]');
    expect(await stored(queue, bare)).toBe('unprintable value');
    expect(await stored(queue, Object.assign(new Error('x'), { code: 1n }))).toMatchObject({ message: 'x', code: '1' });
  });

  it.each([
    ['a getter that throws', () => Object.defineProperty(new Error('x'), 'cause', { get: () => { throw new Error('boom'); } })],
    ['a message that is a cycle', () => { const cycle: { self?: unknown } = {}; cycle.self = cycle; return Object.assign(new Error('x'), { message: cycle }); }],
    ['a message that is a bigint', () => Object.assign(new Error('x'), { message: 1n })],
    ['a toJSON that throws', () => Object.assign(new Error('x'), { name: { toJSON: () => { throw new Error('boom'); } } })],
    ['an AggregateError without errors', () => Object.assign(new AggregateError([], 'x'), { errors: undefined })],
    ['a revoked proxy', () => { const { proxy, revoke } = Proxy.revocable({}, {}); revoke(); return proxy; }],
    ['endless causes', () => Array.from({ length: 20_000 }).reduce<Error>((cause) => new Error('x', { cause }), new Error('x'))],
  ])('should record an error with %s', async (_name, make) => {
    const { queue } = await start();

    await queue.record({ event: event(1), lastError: make(), attempts: 1 });

    expect(await queue.readAll()).toHaveLength(1);
  });

  it('should store the entries in the configured schema', async () => {
    const tenant = await MikroORM.init(options({ schema: 'tenant' }));
    await tenant.schema.create();
    try {
      const { queue } = await start({ schema: 'tenant' });

      await queue.record({ event: event(1), lastError: 'x', attempts: 1 });
      await queue.remove('unknown');

      expect(await queue.readAll()).toHaveLength(1);
      expect(await tenant.em.fork().count(DeadLetterMessageEntity)).toBe(1);
      expect(await observer.em.fork().count(DeadLetterMessageEntity)).toBe(0);
    } finally {
      await tenant.close(true);
    }
  });

  it('should reject, naming the table, without it', async () => {
    const { queue } = await start({ schema: 'empty' });

    await expect(queue.readAll()).rejects.toThrow(/relation "empty.dead_letter_messages" does not exist/);
  });
});

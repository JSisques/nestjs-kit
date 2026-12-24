import 'reflect-metadata';

import {
  generateIntegrationEvent,
  type IInbox,
  type IntegrationEvent,
  type IOutbox,
  type OutboxEntry,
} from '@jsisques/ddd-kit/application';
import {
  DuplicateDropEventBusMiddleware,
  InMemoryDeadLetterQueue,
  OutboxRelay,
  UnitOfWorkNotActiveException,
} from '@jsisques/ddd-kit/infrastructure';
import {
  defineEntity,
  EntityManager,
  MikroORM,
  p,
  UnderscoreNamingStrategy,
  UniqueConstraintViolationException,
  type Options,
} from '@mikro-orm/core';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  InboxMessageEntity,
  INBOX,
  MikroOrmPersistenceModule,
  MikroOrmUnitOfWork,
  OUTBOX,
  OutboxMessageEntity,
  UNIT_OF_WORK,
  type IMikroOrmPersistenceOptions,
} from './index.js';

const Item = defineEntity({
  name: 'Item',
  properties: { id: p.string().primary(), name: p.string() },
});

let container: StartedPostgreSqlContainer;
// A second ORM, with its own connections: it only sees what is committed.
let observer: MikroORM;
const apps: { close(): Promise<void> }[] = [];

type Overrides = Pick<Options, 'schema' | 'clientUrl' | 'namingStrategy'>;

const options = (overrides: Overrides = {}) => ({
  driver: PostgreSqlDriver,
  clientUrl: container.getConnectionUri(),
  entities: [Item, OutboxMessageEntity, InboxMessageEntity],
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
  await observer.em.fork().nativeDelete(Item, {});
  await observer.em.fork().nativeDelete(OutboxMessageEntity, {});
  await observer.em.fork().nativeDelete(InboxMessageEntity, {});
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const start = async (module?: IMikroOrmPersistenceOptions, overrides?: Overrides) => {
  const app = await Test.createTestingModule({
    imports: [MikroOrmModule.forRoot(options(overrides)), MikroOrmPersistenceModule.forRoot(module)],
  }).compile();
  apps.push(app);
  await app.init();
  const outbox = app.get<IOutbox>(OUTBOX);
  const unitOfWork = app.get<MikroOrmUnitOfWork>(UNIT_OF_WORK);
  return {
    em: app.get(EntityManager),
    inbox: app.get<IInbox>(INBOX),
    outbox,
    unitOfWork,
    append: (...events: IntegrationEvent[]) =>
      unitOfWork.run(async () => {
        for (const event of events) await outbox.append(event);
      }),
  };
};

const event = (n: number, payload: unknown = { n }) =>
  generateIntegrationEvent({ name: 'order.placed', occurredAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)), payload });

const events = (count: number) => Array.from({ length: count }, (_, n) => event(n));

const numbers = (entries: readonly OutboxEntry[]) => entries.map((entry) => (entry.event.payload as { n: number }).n);

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, n) => from + n);

const items = async () => (await observer.em.fork().find(Item, {}, { orderBy: { id: 'asc' } })).map(({ id }) => id);

const claimOf = async (inbox: IInbox, id: string): Promise<string> => {
  const claim = await inbox.claim(id);
  if (claim.status !== 'claimed') throw new Error(`Not claimed: ${claim.status}`);
  return claim.token;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('MikroOrmOutbox', () => {
  const claim = { claimant: 'a', limit: 100, leaseMs: 60_000 };

  it('should give back every field of an event, with its date and its payload', async () => {
    const { outbox, append } = await start();
    const stored = {
      ...event(1, { z: 'nul \u0000', a: [null, 1.5, true, '2026-01-01', "?'\\"] }),
      version: 3,
      causationId: 'c-1',
      tenantId: 't-1',
    };
    const before = Date.now();

    await append(stored, event(2, 'just text'));

    const [first, second] = await outbox.readPending();
    expect(first?.event).toStrictEqual(stored);
    expect(Object.keys(first?.event.payload as object)).toStrictEqual(['z', 'a']);
    expect(second?.event.payload).toBe('just text');
    expect(first?.id).toBeTypeOf('string');
    expect(first?.appendedAt).toBeInstanceOf(Date);
    expect(Math.abs((first?.appendedAt.getTime() ?? 0) - before)).toBeLessThan(5_000);
    expect((await outbox.claimPending(claim))[0]).toStrictEqual(first);
  });

  it('should commit the entry with the data of the work, and only then show it', async () => {
    const { em, outbox, unitOfWork } = await start();
    // Its own connections, and not the transaction of the run.
    const seen = () => observer.em.fork({ disableContextResolution: true }).count(OutboxMessageEntity);

    await unitOfWork.run(async () => {
      em.persist(em.create(Item, { id: 'i-1', name: 'fern' }));
      await outbox.append(event(1));
      expect(await seen()).toBe(0);
    });

    expect(await items()).toStrictEqual(['i-1']);
    expect(numbers(await outbox.readPending())).toStrictEqual([1]);
  });

  it('should drop the entry with the data when the work fails', async () => {
    const { em, outbox, unitOfWork } = await start();

    await expect(
      unitOfWork.run(async () => {
        em.persist(em.create(Item, { id: 'i-1', name: 'fern' }));
        await em.flush();
        await outbox.append(event(1));
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(await items()).toStrictEqual([]);
    expect(await outbox.readPending()).toStrictEqual([]);
  });

  it('should drop only the entries of a nested run that fails and that the work catches', async () => {
    const { outbox, unitOfWork } = await start();

    await unitOfWork.run(async () => {
      await outbox.append(event(1));
      await unitOfWork
        .run(async () => {
          await outbox.append(event(2));
          throw new Error('failed');
        })
        .catch(() => {});
      await outbox.append(event(3));
    });

    expect(numbers(await outbox.readPending())).toStrictEqual([1, 3]);
  });

  it('should reject an append outside a run, and store nothing', async () => {
    const { outbox } = await start();

    await expect(outbox.append(event(1))).rejects.toBeInstanceOf(UnitOfWorkNotActiveException);

    expect(await outbox.readPending()).toStrictEqual([]);
  });

  it('should read and claim in append order, past the ninth entry', async () => {
    const { outbox, append } = await start();
    await append(...events(12));
    // Rewritten rows move in the table, so its order is no longer that of the appends.
    await outbox.claimPending({ claimant: 'x', limit: 3, leaseMs: 60_000 });
    await outbox.release('x');

    expect(numbers(await outbox.readPending())).toStrictEqual(range(0, 12));
    expect(numbers(await outbox.readPending(10))).toStrictEqual(range(0, 10));
    expect(numbers(await outbox.claimPending({ ...claim, limit: 11 }))).toStrictEqual(range(0, 11));
    expect(numbers(await outbox.claimPending(claim))).toStrictEqual([11]);
    expect(numbers(await outbox.readPending())).toStrictEqual(range(0, 12));
  });

  it('should not give a claimant its own live entries again, and free all of them on release', async () => {
    const { outbox, append } = await start();
    await append(...events(3));

    expect(numbers(await outbox.claimPending({ ...claim, limit: 2 }))).toStrictEqual([0, 1]);
    expect(numbers(await outbox.claimPending(claim))).toStrictEqual([2]);
    expect(await outbox.claimPending(claim)).toStrictEqual([]);

    await outbox.release('b');
    expect(await outbox.claimPending({ ...claim, claimant: 'b' })).toStrictEqual([]);

    await outbox.release('a');
    expect(numbers(await outbox.claimPending({ ...claim, claimant: 'b' }))).toStrictEqual([0, 1, 2]);
  });

  it('should let another claimant take an entry whose lease has expired, and keep it from the first', async () => {
    const { outbox, append } = await start();
    await append(event(1));
    await outbox.claimPending({ ...claim, leaseMs: 50 });
    await sleep(100);

    expect(numbers(await outbox.claimPending({ ...claim, claimant: 'b' }))).toStrictEqual([1]);
    await outbox.release('a');
    expect(await outbox.claimPending(claim)).toStrictEqual([]);
  });

  it('should never give two parallel claimants the same entry', async () => {
    const { outbox, append } = await start();
    await append(...events(60));

    const batches = await Promise.all(range(0, 12).map((n) => outbox.claimPending({ ...claim, claimant: `${n}`, limit: 5 })));

    for (const batch of batches) expect(numbers(batch)).toStrictEqual([...numbers(batch)].sort((a, b) => a - b));
    expect(batches.flatMap(numbers).sort((a, b) => a - b)).toStrictEqual(range(0, 60));
  });

  it('should skip the entries that another transaction is claiming, without waiting for it', async () => {
    const { outbox, unitOfWork, append } = await start();
    await append(...events(3));
    let end = (): void => {};
    let running: Promise<void> | undefined;

    await new Promise<void>((claimed) => {
      running = unitOfWork.run(async () => {
        await outbox.claimPending({ ...claim, limit: 2 });
        claimed();
        await new Promise<void>((resolve) => {
          end = resolve;
        });
      });
    });

    try {
      expect(numbers(await outbox.claimPending({ ...claim, claimant: 'b' }))).toStrictEqual([2]);
    } finally {
      end();
      await running;
    }
  }, 5_000);

  it('should count the lease from the claim, not from the start of the transaction', async () => {
    const { outbox, unitOfWork, append } = await start();
    await append(event(1));

    await unitOfWork.run(async () => {
      await outbox.readPending();
      await sleep(300);
      await outbox.claimPending({ ...claim, leaseMs: 200 });
      expect(await outbox.claimPending({ ...claim, claimant: 'b' })).toStrictEqual([]);
      await sleep(250);
      expect(numbers(await outbox.claimPending({ ...claim, claimant: 'b' }))).toStrictEqual([1]);
    });
  });

  it('should remove an entry that was sent or discarded, and ignore an unknown id', async () => {
    const { outbox, append } = await start();
    await append(...events(3));
    const [first, second] = await outbox.readPending();

    await outbox.markSent(first?.id ?? '');
    await outbox.discard(second?.id ?? '');
    for (const id of ['', 'not a uuid', "'; drop table outbox_messages; --", '01890000-0000-7000-8000-000000000000']) {
      await expect(outbox.markSent(id)).resolves.toBeUndefined();
      await expect(outbox.discard(id)).resolves.toBeUndefined();
    }

    expect(numbers(await outbox.readPending())).toStrictEqual([2]);
    expect(await observer.em.fork().count(OutboxMessageEntity)).toBe(1);
  });

  it('should reject an invalid limit or lease, and claim nothing', async () => {
    const { outbox, append } = await start();
    await append(event(1));

    await expect(outbox.readPending(0)).rejects.toBeInstanceOf(TypeError);
    await expect(outbox.claimPending({ ...claim, limit: 1.5 })).rejects.toBeInstanceOf(TypeError);
    await expect(outbox.claimPending({ ...claim, leaseMs: 0 })).rejects.toBeInstanceOf(TypeError);

    expect(numbers(await outbox.claimPending(claim))).toStrictEqual([1]);
  });

  it('should let the OutboxRelay of ddd-kit deliver in append order, across several batches', async () => {
    const { outbox, append } = await start();
    await append(...events(12));
    const delivered: number[] = [];
    const publisher = { publish: async (sent: IntegrationEvent) => void delivered.push((sent.payload as { n: number }).n) };

    await new OutboxRelay(outbox, publisher, new InMemoryDeadLetterQueue(), undefined, { batchSize: 5 }).relay();

    expect(delivered).toStrictEqual(range(0, 12));
    expect(await outbox.readPending()).toStrictEqual([]);
  });
});

describe('MikroOrmInbox', () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('should reject inboxLeaseMs %s when it is configured', (inboxLeaseMs) => {
    expect(() => MikroOrmPersistenceModule.forRoot({ inboxLeaseMs })).toThrow(TypeError);
  });

  it('should let a claim expire after 5 minutes by default', async () => {
    const { inbox } = await start();
    const before = Date.now();

    await claimOf(inbox, 'm-1');

    const { expiresAt } = await observer.em.fork().findOneOrFail(InboxMessageEntity, 'm-1');
    expect(Math.abs(new Date(expiresAt ?? 0).getTime() - before - 300_000)).toBeLessThan(5_000);
  });

  it('should give only one of two parallel claims the message', async () => {
    const { inbox } = await start();

    const claims = await Promise.all([inbox.claim('m-1'), inbox.claim('m-1')]);

    expect(claims.map(({ status }) => status).sort()).toStrictEqual(['claimed', 'in-progress']);
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a text', 'text'],
    ['a text that looks like JSON', '1'],
    ['the text null', 'null'],
    ['a number', 0],
    ['false', false],
    ['an object', { b: 'nul \u0000', a: [1, null] }],
  ])('should give a processed message its value back: %s', async (_name, value) => {
    const { inbox } = await start();

    await inbox.complete('m-1', await claimOf(inbox, 'm-1'), value);

    expect(await inbox.claim('m-1')).toStrictEqual({ status: 'processed', value });
  });

  it('should complete once, and never release a processed message', async () => {
    const { inbox } = await start();
    const token = await claimOf(inbox, 'm-1');

    await inbox.complete('m-1', token, 'first');
    await inbox.complete('m-1', token, 'second');
    await inbox.release('m-1', token);

    expect(await inbox.claim('m-1')).toStrictEqual({ status: 'processed', value: 'first' });
  });

  it('should let a released message be claimed again, with a new token', async () => {
    const { inbox } = await start();
    const first = await claimOf(inbox, 'm-1');

    await inbox.release('m-1', first);

    expect(await claimOf(inbox, 'm-1')).not.toBe(first);
  });

  it('should ignore an unknown id and a stale token', async () => {
    const { inbox } = await start();
    const token = await claimOf(inbox, 'm-1');

    for (const [id, stale] of [
      ['m-1', 'stale'],
      ['m-1', ''],
      ['not a uuid', token],
    ] as const) {
      await expect(inbox.complete(id, stale, 'x')).resolves.toBeUndefined();
      await expect(inbox.release(id, stale)).resolves.toBeUndefined();
    }

    expect(await inbox.claim('m-1')).toStrictEqual({ status: 'in-progress' });
    expect(await observer.em.fork().count(InboxMessageEntity)).toBe(1);
  });

  it('should let an expired claim be taken, and ignore the run that lost it', async () => {
    const { inbox } = await start({ inboxLeaseMs: 500 });
    const first = await claimOf(inbox, 'm-1');
    await sleep(600);
    const second = await claimOf(inbox, 'm-1');
    expect(second).not.toBe(first);

    await inbox.complete('m-1', first, 'late');
    await inbox.release('m-1', first);

    expect(await inbox.claim('m-1')).toStrictEqual({ status: 'in-progress' });
  });

  it('should not let a duplicate extend a live claim', async () => {
    const { inbox } = await start({ inboxLeaseMs: 2000 });
    // One sleep is shorter than the lease, and both together are longer.
    await claimOf(inbox, 'm-1');
    await sleep(1250);
    expect(await inbox.claim('m-1')).toStrictEqual({ status: 'in-progress' });
    await sleep(1250);

    expect(await inbox.claim('m-1')).toMatchObject({ status: 'claimed' });
  });

  it('should keep the time at which a message was processed', async () => {
    const { inbox } = await start();
    const token = await claimOf(inbox, 'm-1');
    const processedAt = async () => (await observer.em.fork().findOneOrFail(InboxMessageEntity, 'm-1')).processedAt;
    expect(await processedAt()).toBeNull();

    await inbox.complete('m-1', token);

    expect(Math.abs(new Date((await processedAt()) ?? 0).getTime() - Date.now())).toBeLessThan(5_000);
  });

  it('should delete only what was processed before the date, and count it', async () => {
    const { inbox } = await start();
    const date = new Date('2026-01-02T03:04:05.678Z');
    const processedAt = { old: new Date(date.getTime() - 1), exact: date, recent: new Date(date.getTime() + 1) };
    for (const [id, at] of Object.entries(processedAt)) {
      await inbox.complete(id, await claimOf(inbox, id), id);
      await observer.em.fork().nativeUpdate(InboxMessageEntity, id, { processedAt: at });
    }
    await claimOf(inbox, 'held');
    await observer.em.fork().nativeUpdate(InboxMessageEntity, 'held', { expiresAt: new Date(0) });

    expect(await inbox.prune(date)).toBe(1);
    expect(await inbox.prune(date)).toBe(0);

    const left = await observer.em.fork().find(InboxMessageEntity, {}, { orderBy: { id: 'asc' } });
    expect(left.map(({ id }) => id)).toStrictEqual(['exact', 'held', 'recent']);
    expect(await inbox.claim('exact')).toStrictEqual({ status: 'processed', value: 'exact' });
    expect(await inbox.claim('old')).toMatchObject({ status: 'claimed' });
  });

  it('should keep the messages when the run that prunes them fails', async () => {
    const { inbox, unitOfWork } = await start();
    await inbox.complete('m-1', await claimOf(inbox, 'm-1'), 'done');

    await expect(
      unitOfWork.run(async () => {
        expect(await inbox.prune(new Date(Date.now() + 60_000))).toBe(1);
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(await inbox.claim('m-1')).toStrictEqual({ status: 'processed', value: 'done' });
  });

  it('should complete late when nobody took the claim, and never expire a processed message', async () => {
    const { inbox } = await start({ inboxLeaseMs: 50 });
    const token = await claimOf(inbox, 'm-1');
    await sleep(100);

    await inbox.complete('m-1', token, 'late');
    await sleep(100);

    expect(await inbox.claim('m-1')).toStrictEqual({ status: 'processed', value: 'late' });
  });

  it('should handle a message once when two duplicates claim, write and complete in one run each', async () => {
    const { em, inbox, unitOfWork } = await start();
    const handle = (n: number) =>
      unitOfWork.run(async () => {
        const claim = await inbox.claim('m-1');
        if (claim.status !== 'claimed') return claim.status;
        await em.insert(Item, { id: `i-${n}`, name: 'fern' });
        await sleep(100);
        await inbox.complete('m-1', claim.token);
        return claim.status;
      });

    const results = await Promise.all([handle(1), handle(2)]);

    expect(results.sort()).toStrictEqual(['claimed', 'processed']);
    expect(await items()).toHaveLength(1);
  });

  it('should free the message at once when the run fails', async () => {
    const { inbox, unitOfWork } = await start();

    await expect(
      unitOfWork.run(async () => {
        await claimOf(inbox, 'm-1');
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(await inbox.claim('m-1')).toMatchObject({ status: 'claimed' });
  });

  it('should not hang with more duplicates in runs than the pool has connections', async () => {
    const { em, inbox, unitOfWork } = await start();
    const handle = (n: number) =>
      unitOfWork.run(async () => {
        const claim = await inbox.claim('m-1');
        if (claim.status !== 'claimed') return claim.status;
        await em.insert(Item, { id: `i-${n}`, name: 'fern' });
        await inbox.complete('m-1', claim.token);
        return claim.status;
      });

    const results = await Promise.all(range(0, 30).map(handle));

    expect(results.filter((status) => status === 'claimed')).toHaveLength(1);
    expect(results.filter((status) => status === 'processed')).toHaveLength(29);
    expect(await items()).toHaveLength(1);
  }, 15_000);

  it('should work with the DuplicateDropEventBusMiddleware of ddd-kit', async () => {
    const { inbox } = await start();
    const middleware = new DuplicateDropEventBusMiddleware(inbox);
    const message = event(1);
    let handled = 0;
    const deliver = () => middleware.handle(message, async () => void handled++);

    await expect(middleware.handle(message, () => Promise.reject(new Error('failed')))).rejects.toThrow('failed');
    await deliver();
    await deliver();

    expect(handled).toBe(1);
  });

  it('should rethrow the database error of a handler that fails inside a run, and free the message', async () => {
    const { em, inbox, unitOfWork } = await start();
    await observer.em.fork().insert(Item, { id: 'i-1', name: 'fern' });
    const released: unknown[] = [];
    const middleware = new DuplicateDropEventBusMiddleware(inbox, { onReleaseError: (error) => void released.push(error) });
    const message = event(1);
    let thrown: unknown;

    const failure = await unitOfWork
      .run(() =>
        middleware.handle(message, async () => {
          try {
            await em.insert(Item, { id: 'i-1', name: 'moss' });
          } catch (error) {
            thrown = error;
            throw error;
          }
        }),
      )
      .catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(UniqueConstraintViolationException);
    expect(failure).toBe(thrown);
    // The transaction is aborted, so the release fails too: the rollback frees the message.
    expect(released).toHaveLength(1);
    expect(await inbox.claim(message.eventId)).toMatchObject({ status: 'claimed' });
  });
});

describe('without its tables', () => {
  it('should reject the outbox and the inbox, naming the table', async () => {
    const { inbox, outbox } = await start(undefined, { schema: 'empty' });

    await expect(outbox.readPending()).rejects.toThrow(/relation "empty.outbox_messages" does not exist/);
    await expect(inbox.claim('m-1')).rejects.toThrow(/relation "empty.inbox_messages" does not exist/);
  });
});

describe('in a schema of its own', () => {
  it('should store the outbox and the inbox there', async () => {
    const tenant = await MikroORM.init(options({ schema: 'tenant' }));
    await tenant.schema.create();
    try {
      const { inbox, outbox, append } = await start(undefined, { schema: 'tenant' });

      await append(...events(2));
      expect(numbers(await outbox.claimPending({ claimant: 'a', limit: 1, leaseMs: 60_000 }))).toStrictEqual([0]);
      await outbox.release('a');
      await outbox.markSent((await outbox.readPending())[0]?.id ?? '');
      await outbox.discard('unknown');
      await inbox.complete('m-1', await claimOf(inbox, 'm-1'), 'done');
      await inbox.release('m-2', await claimOf(inbox, 'm-2'));

      expect(await inbox.claim('m-1')).toStrictEqual({ status: 'processed', value: 'done' });
      expect(numbers(await outbox.readPending())).toStrictEqual([1]);
      expect(await tenant.em.fork().count(OutboxMessageEntity)).toBe(1);
      expect(await tenant.em.fork().count(InboxMessageEntity)).toBe(1);
      expect(await observer.em.fork().count(OutboxMessageEntity)).toBe(0);
      expect(await observer.em.fork().count(InboxMessageEntity)).toBe(0);
      expect(await inbox.prune(new Date(Date.now() + 60_000))).toBe(1);
    } finally {
      await tenant.close(true);
    }
  });
});

describe('with a search_path of its own', () => {
  it('should use the tables that the migrations of the application create there', async () => {
    const connection = observer.em.getConnection();
    await connection.execute('create database own');
    await connection.execute('alter database own set search_path = app_ns');
    const clientUrl = Object.assign(new URL(container.getConnectionUri()), { pathname: '/own' }).href;
    const own = await MikroORM.init(options({ clientUrl }));
    await own.em.getConnection().execute('create schema app_ns');
    await own.schema.create();
    await own.close(true);
    const { em, inbox, outbox, append } = await start(undefined, { clientUrl });

    await append(event(1));
    await claimOf(inbox, 'm-1');

    expect(numbers(await outbox.readPending())).toStrictEqual([1]);
    expect(await em.fork().count(OutboxMessageEntity)).toBe(1);
    expect(await em.fork().count(InboxMessageEntity)).toBe(1);
  });
});

describe('with a naming strategy of its own', () => {
  it('should use the columns that the migrations of the application create', async () => {
    class PrefixedColumns extends UnderscoreNamingStrategy {
      override propertyToColumnName(property: string): string {
        return `c_${super.propertyToColumnName(property)}`;
      }
    }
    const overrides = { schema: 'named', namingStrategy: PrefixedColumns };
    const own = await MikroORM.init(options(overrides));
    await own.schema.create();
    await own.close(true);
    const { inbox, outbox, append } = await start(undefined, overrides);

    await append(event(1));
    expect(numbers(await outbox.claimPending({ claimant: 'a', limit: 1, leaseMs: 60_000 }))).toStrictEqual([1]);
    await outbox.release('a');
    await inbox.complete('m-1', await claimOf(inbox, 'm-1'), 'done');

    expect(numbers(await outbox.readPending())).toStrictEqual([1]);
    expect(await inbox.claim('m-1')).toStrictEqual({ status: 'processed', value: 'done' });
    expect(await inbox.prune(new Date(Date.now() + 60_000))).toBe(1);
  });
});

import 'reflect-metadata';

import {
  generateIntegrationEvent,
  type IInbox,
  type IntegrationEvent,
  type IOutbox,
  type OutboxEntry,
} from '@jsisques/ddd-kit/application';
import { UnitOfWorkNotActiveException } from '@jsisques/ddd-kit/infrastructure';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { DataSource, DefaultNamingStrategy, EntitySchema, type DataSourceOptions } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  INBOX,
  InboxMessageEntity,
  OUTBOX,
  OutboxMessageEntity,
  TypeOrmPersistenceModule,
  TypeOrmUnitOfWork,
  UNIT_OF_WORK,
} from './index.js';

interface IItem {
  id: string;
}

const Item = new EntitySchema<IItem>({ name: 'Item', columns: { id: { type: 'text', primary: true } } });

let container: StartedPostgreSqlContainer;
// A second DataSource, with its own connections: it only sees what is committed.
let observer: DataSource;
const apps: { close(): Promise<void> }[] = [];

interface IOverrides {
  schema?: string;
  namingStrategy?: DefaultNamingStrategy;
  entities?: EntitySchema[];
}

const options = (overrides: IOverrides = {}): DataSourceOptions => ({
  type: 'postgres',
  url: container.getConnectionUri(),
  entities: [Item, OutboxMessageEntity, InboxMessageEntity],
  ...overrides,
});

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18-alpine').start();
  observer = await new DataSource({ ...options(), synchronize: true }).initialize();
}, 300_000);

afterAll(async () => {
  await observer?.destroy();
  await container?.stop();
});

beforeEach(async () => {
  for (const entity of [Item, OutboxMessageEntity, InboxMessageEntity]) await observer.manager.clear(entity);
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const start = async (inboxLeaseMs?: number, overrides?: IOverrides) => {
  const app = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot(options(overrides)),
      TypeOrmPersistenceModule.forRoot(inboxLeaseMs === undefined ? {} : { inboxLeaseMs }),
    ],
  }).compile();
  apps.push(app);
  await app.init();
  const outbox = app.get<IOutbox>(OUTBOX);
  const unitOfWork = app.get<TypeOrmUnitOfWork>(UNIT_OF_WORK);
  return {
    inbox: app.get<IInbox>(INBOX),
    outbox,
    unitOfWork,
    insert: async (id: string) => void (await unitOfWork.manager.insert(Item, { id })),
    append: (...events: IntegrationEvent[]) =>
      unitOfWork.run(async () => {
        for (const event of events) await outbox.append(event);
      }),
  };
};

/** Creates the tables of `overrides`, in a schema of its own. */
const createSchema = async (name: string, overrides: IOverrides): Promise<DataSource> => {
  await observer.query(`create schema "${name}"`);
  const own = await new DataSource(options(overrides)).initialize();
  await own.synchronize();
  return own;
};

const event = (n: number, payload: unknown = { n }) =>
  generateIntegrationEvent({ name: 'order.placed', occurredAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)), payload });

const numbers = (entries: readonly OutboxEntry[]) => entries.map((entry) => (entry.event.payload as { n: number }).n);

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, n) => from + n);

const items = async () => (await observer.manager.find(Item, { order: { id: 'ASC' } })).map(({ id }) => id);

const claimOf = async (inbox: IInbox, id: string): Promise<string> => {
  const claim = await inbox.claim(id);
  if (claim.status !== 'claimed') throw new Error(`Not claimed: ${claim.status}`);
  return claim.token;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const claim = { claimant: 'a', limit: 100, leaseMs: 60_000 };

describe('TypeOrmOutbox', () => {
  it('should give back every field of an event, with its dates, its payload and its ? $1 and U+0000', async () => {
    const { outbox, append } = await start();
    const stored = { ...event(1, { z: 'nul \u0000', a: ["?'\\ $1 ??"] }), version: 3, causationId: 'c-1', tenantId: 't-1' };
    const before = Date.now();

    await append(stored);

    const [entry] = await outbox.readPending();
    expect(entry?.event).toStrictEqual(stored);
    expect(entry?.appendedAt).toBeInstanceOf(Date);
    expect(Math.abs((entry?.appendedAt.getTime() ?? 0) - before)).toBeLessThan(5_000);
    expect((await outbox.claimPending(claim))[0]).toStrictEqual(entry);
  });

  it('should commit the entry with the data of the work, and drop both when it fails', async () => {
    const { outbox, unitOfWork, insert } = await start();
    const seen = () => observer.manager.count(OutboxMessageEntity);

    await unitOfWork.run(async () => {
      await insert('kept');
      await outbox.append(event(1));
      expect(await seen()).toBe(0);
    });
    await expect(
      unitOfWork.run(async () => {
        await insert('dropped');
        await outbox.append(event(2));
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(await items()).toStrictEqual(['kept']);
    expect(numbers(await outbox.readPending())).toStrictEqual([1]);
  });

  it('should reject an append outside a run, and store nothing', async () => {
    const { outbox } = await start();

    await expect(outbox.append(event(1))).rejects.toBeInstanceOf(UnitOfWorkNotActiveException);

    expect(await observer.manager.count(OutboxMessageEntity)).toBe(0);
  });

  it('should read and claim in append order up to the limit, and free the entries on release', async () => {
    const { outbox, append } = await start();
    await append(...range(0, 12).map((n) => event(n)));

    expect(numbers(await outbox.readPending(10))).toStrictEqual(range(0, 10));
    expect(numbers(await outbox.claimPending({ ...claim, limit: 11 }))).toStrictEqual(range(0, 11));
    expect(numbers(await outbox.claimPending({ ...claim, claimant: 'b' }))).toStrictEqual([11]);
    await outbox.release('a');
    expect(numbers(await outbox.claimPending({ ...claim, claimant: 'b', limit: 2 }))).toStrictEqual([0, 1]);
    expect(numbers(await outbox.readPending())).toStrictEqual(range(0, 12));
  });

  it('should let another claimant take an entry whose lease has expired, and remove it once sent', async () => {
    const { outbox, append } = await start();
    await append(event(1), event(2));
    await outbox.claimPending({ ...claim, leaseMs: 50 });
    await sleep(100);

    const [first, second] = await outbox.claimPending({ ...claim, claimant: 'b' });
    await outbox.markSent(first?.id ?? '');
    await outbox.discard(second?.id ?? '');

    expect(first && second && numbers([first, second])).toStrictEqual([1, 2]);
    expect(await observer.manager.count(OutboxMessageEntity)).toBe(0);
  });

  it('should never give two parallel relays the same entry', async () => {
    const { outbox, append } = await start();
    await append(...range(0, 60).map((n) => event(n)));

    const batches = await Promise.all(range(0, 12).map((n) => outbox.claimPending({ ...claim, claimant: `${n}`, limit: 5 })));

    expect(batches.flatMap(numbers).sort((a, b) => a - b)).toStrictEqual(range(0, 60));
  });
});

describe('TypeOrmInbox', () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('should reject inboxLeaseMs %s when it is configured', (inboxLeaseMs) => {
    expect(() => TypeOrmPersistenceModule.forRoot({ inboxLeaseMs })).toThrow(TypeError);
  });

  it('should let a claim expire after 5 minutes by default', async () => {
    const { inbox } = await start();
    const before = Date.now();

    await claimOf(inbox, 'm-1');

    const { expiresAt } = await observer.manager.findOneByOrFail(InboxMessageEntity, { id: 'm-1' });
    expect(Math.abs((expiresAt?.getTime() ?? 0) - before - 300_000)).toBeLessThan(5_000);
  });

  it('should give only one of two parallel claims the message, and in-progress to the other', async () => {
    const { inbox } = await start();

    const claims = await Promise.all([inbox.claim('m-1'), inbox.claim('m-1')]);

    expect(claims.map(({ status }) => status).sort()).toStrictEqual(['claimed', 'in-progress']);
  });

  it.each([
    ['without a value', undefined],
    ['with null', null],
    ['with an object', { b: 'nul \u0000 ? $1', a: [1, null] }],
  ])('should complete a message %s, and never release it', async (_name, value) => {
    const { inbox } = await start();
    const token = await claimOf(inbox, 'm-1');

    await inbox.complete('m-1', token, value);
    await inbox.release('m-1', token);

    expect(await inbox.claim('m-1')).toStrictEqual({ status: 'processed', value });
  });

  it('should let a released or expired message be claimed again', async () => {
    const { inbox } = await start(100);
    const first = await claimOf(inbox, 'm-1');
    await inbox.release('m-1', first);
    const second = await claimOf(inbox, 'm-1');
    await sleep(150);

    const third = await claimOf(inbox, 'm-1');

    expect(new Set([first, second, third]).size).toBe(3);
  });

  it('should delete only what was processed before the date, and count it', async () => {
    const { inbox } = await start();
    const date = new Date('2026-01-02T03:04:05.678Z');
    for (const [id, offset] of [['old', -1], ['exact', 0]] as const) {
      await inbox.complete(id, await claimOf(inbox, id));
      await observer.manager.update(InboxMessageEntity, id, { processedAt: new Date(date.getTime() + offset) });
    }
    await claimOf(inbox, 'held');

    expect(await inbox.prune(date)).toBe(1);
    expect(await inbox.prune(date)).toBe(0);
    expect(await observer.manager.count(InboxMessageEntity)).toBe(2);
  });

  it('should make a duplicate in a run wait for the first, and handle the message once', async () => {
    const { inbox, unitOfWork, insert } = await start();
    const handle = (n: number) =>
      unitOfWork.run(async () => {
        const claimed = await inbox.claim('m-1');
        if (claimed.status !== 'claimed') return claimed.status;
        await insert(`i-${n}`);
        await sleep(100);
        await inbox.complete('m-1', claimed.token);
        return claimed.status;
      });

    const results = await Promise.all([handle(1), handle(2)]);

    expect(results.sort()).toStrictEqual(['claimed', 'processed']);
    expect(await items()).toHaveLength(1);
  });

  it('should prune and claim in the running transaction', async () => {
    const { inbox, unitOfWork } = await start();
    await inbox.complete('done', await claimOf(inbox, 'done'));

    await expect(
      unitOfWork.run(async () => {
        expect(await inbox.prune(new Date(Date.now() + 60_000))).toBe(1);
        await claimOf(inbox, 'm-1');
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(await inbox.claim('done')).toStrictEqual({ status: 'processed', value: undefined });
    expect(await inbox.claim('m-1')).toMatchObject({ status: 'claimed' });
  });
});

it('should reject the operations of code that outlived its run, and store nothing', async () => {
  const { inbox, outbox, unitOfWork } = await start();
  let end = (): void => {};
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  let late: Promise<unknown>[] = [];

  await unitOfWork.run(() => {
    late = [ended.then(() => inbox.claim('m-1')), ended.then(() => outbox.claimPending(claim))];
  });
  end();

  for (const operation of late) await expect(operation).rejects.toThrow(UnitOfWorkNotActiveException);
  expect(await inbox.claim('m-1')).toMatchObject({ status: 'claimed' });
});

describe('in a schema of its own', () => {
  const inSchema = (entity: EntitySchema, schema: string) => new EntitySchema({ ...entity.options, schema });

  it.each([
    ['of the DataSource', 'tenant', { schema: 'tenant' }],
    // A copy with the same name, which is how TypeORM gives one entity another schema.
    ['of each entity', 'apart', { entities: [inSchema(OutboxMessageEntity, 'apart'), inSchema(InboxMessageEntity, 'apart')] }],
  ])('should use the tables of the schema %s', async (_name, schema, overrides) => {
    const own = await createSchema(schema, overrides);
    try {
      const { inbox, outbox, append } = await start(undefined, overrides);

      await append(event(1));
      await inbox.complete('m-1', await claimOf(inbox, 'm-1'), 'done');

      expect(numbers(await outbox.claimPending(claim))).toStrictEqual([1]);
      const count = async (table: string) => (await observer.query<{ n: number }[]>(`select count(*)::int as n from ${table}`))[0]?.n;
      expect(await count(`${schema}.outbox_messages`)).toBe(1);
      expect(await count(`${schema}.inbox_messages`)).toBe(1);
      expect(await observer.manager.count(OutboxMessageEntity)).toBe(0);
      expect(await inbox.prune(new Date(Date.now() + 60_000))).toBe(1);
    } finally {
      await own.destroy();
    }
  });
});

describe('with a naming strategy of its own', () => {
  it('should use the columns that the migrations of the application create', async () => {
    // Keeps the names given by the entity, as the usual snake case strategies do, and renames the rest.
    class PrefixedColumns extends DefaultNamingStrategy {
      override columnName(property: string, custom: string, prefixes: string[]): string {
        return custom || `c_${super.columnName(property, custom, prefixes)}`;
      }
    }
    const overrides = { schema: 'named', namingStrategy: new PrefixedColumns() };
    const own = await createSchema('named', overrides);
    await own.destroy();
    const { inbox, outbox, append } = await start(undefined, overrides);

    await append(event(1));
    expect(numbers(await outbox.claimPending(claim))).toStrictEqual([1]);
    await inbox.complete('m-1', await claimOf(inbox, 'm-1'), 'done');

    expect(await inbox.claim('m-1')).toStrictEqual({ status: 'processed', value: 'done' });
  });
});

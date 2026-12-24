import 'reflect-metadata';

import {
  DomainEvent,
  EventSourcedAggregateRoot,
  generateEventMetadata,
  UuidValueObject,
  VersionConflictException,
  type IEventMetadata,
  type IEventStore,
} from '@jsisques/ddd-kit/domain';
import { EventSourcedRepository } from '@jsisques/ddd-kit/infrastructure';
import { defineEntity, EntityManager, MikroORM, p, UnderscoreNamingStrategy, type Options } from '@mikro-orm/core';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  EVENT_STORE,
  MikroOrmPersistenceModule,
  MikroOrmUnitOfWork,
  StoredEventEntity,
  UNIT_OF_WORK,
  type IMikroOrmPersistenceOptions,
} from './index.js';

class NoteAdded extends DomainEvent {
  static readonly EVENT_NAME = 'NOTE_ADDED';

  constructor(
    metadata: IEventMetadata,
    readonly note: unknown,
    readonly dueAt: Date,
  ) {
    super(metadata);
  }
}

class NoteForgotten extends DomainEvent {
  static readonly EVENT_NAME = 'NOTE_FORGOTTEN';

  constructor(metadata: IEventMetadata) {
    super(metadata);
  }
}

const eventsOfTheApplication: IMikroOrmPersistenceOptions['events'] = {
  NOTE_ADDED: (stored) => new NoteAdded(stored, stored.note, new Date(stored.dueAt as string)),
};

const Item = defineEntity({ name: 'Item', properties: { id: p.string().primary() } });

let container: StartedPostgreSqlContainer;
// A second ORM, with its own connections: it only sees what is committed.
let observer: MikroORM;
const apps: { close(): Promise<void> }[] = [];

type Overrides = Pick<Options, 'schema' | 'clientUrl' | 'namingStrategy'>;

const options = (overrides: Overrides = {}) => ({
  driver: PostgreSqlDriver,
  clientUrl: container.getConnectionUri(),
  entities: [Item, StoredEventEntity],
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
  await observer.em.fork().nativeDelete(StoredEventEntity, {});
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const start = async (overrides?: Overrides, events = eventsOfTheApplication) => {
  const app = await Test.createTestingModule({
    imports: [MikroOrmModule.forRoot(options(overrides)), MikroOrmPersistenceModule.forRoot({ events })],
  }).compile();
  apps.push(app);
  await app.init();
  return {
    em: app.get(EntityManager),
    store: app.get<IEventStore>(EVENT_STORE),
    unitOfWork: app.get<MikroOrmUnitOfWork>(UNIT_OF_WORK),
  };
};

const added = (version: number, note: unknown = version) =>
  new NoteAdded(
    generateEventMetadata({ occurredAt: new Date(1_000 * version), aggregateId: 'a', aggregateType: 'Note', aggregateVersion: version }),
    note,
    new Date(5_000),
  );

const versions = (events: readonly DomainEvent[]) => events.map(({ aggregateVersion }) => aggregateVersion);

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, n) => from + n);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A run that stops after `work` until `end` is called. */
const heldRun = async (unitOfWork: MikroOrmUnitOfWork, work: () => Promise<void>) => {
  let end = (): void => {};
  let done: Promise<void> = Promise.resolve();
  await new Promise<void>((reached, failed) => {
    done = unitOfWork.run(async () => {
      await work();
      const ended = new Promise<void>((resolve) => {
        end = resolve;
      });
      reached();
      await ended;
    });
    done.catch(failed);
  });
  return { end: () => end(), done };
};

describe('append and read', () => {
  it('should give back each event as an instance of its class, with every field', async () => {
    const { store } = await start();
    const event = added(1, { z: 'nul \u0000', a: [null, 1.5, true, "?'\\"] });

    await store.append('s', [event], 0);

    const [read] = await store.read('s', 0);
    expect(read).toBeInstanceOf(NoteAdded);
    expect(read).toStrictEqual(event);
    expect(Object.keys((read as NoteAdded).note as object)).toStrictEqual(['z', 'a']);
  });

  it('should read one stream from a version, inclusive, and an unknown stream as empty', async () => {
    const { store } = await start();
    await store.append('s', range(1, 12).map((version) => added(version)), 0);
    await store.append('other', [added(1)], 0);
    await store.append('s', [added(12)], 11);

    expect(versions(await store.read('s', 0))).toStrictEqual(range(1, 13));
    expect(versions(await store.read('s', 11))).toStrictEqual([11, 12]);
    expect(await store.read('s', 13)).toStrictEqual([]);
    expect(await store.read('unknown', 0)).toStrictEqual([]);
  });

  it.each([0, 1, 3, Number.NaN])('should reject expectedVersion %s for a stream at 2, and store nothing', async (expected) => {
    const { store } = await start();
    await store.append('s', [added(1), added(2)], 0);

    const failure = await store.append('s', [added(3)], expected).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(VersionConflictException);
    expect(failure).toMatchObject({ storedVersion: 2, attemptedVersion: expected });
    await expect(store.append('s', [], expected)).rejects.toBeInstanceOf(VersionConflictException);
    expect(versions(await store.read('s', 0))).toStrictEqual([1, 2]);
  });

  it.each([[[2]], [[1, 3]], [[1, 1]], [[Number.NaN]]])('should reject the versions %j for a new stream, and store nothing', async (batch) => {
    const { store } = await start();

    await expect(store.append('s', batch.map((version) => Object.assign(added(1), { aggregateVersion: version })), 0)).rejects.toBeInstanceOf(
      RangeError,
    );

    expect(await store.readAll(0)).toStrictEqual([]);
  });

  it('should accept an append without events at the stored version', async () => {
    const { store } = await start();

    await store.append('s', [], 0);

    expect(await store.readAll(0)).toStrictEqual([]);
  });

  it('should reject an event that the application did not declare, and store nothing', async () => {
    const { store } = await start();
    const { aggregateId, aggregateType, occurredAt } = added(2);
    const forgotten = new NoteForgotten(generateEventMetadata({ occurredAt, aggregateId, aggregateType, aggregateVersion: 2 }));

    await expect(store.append('s', [added(1), forgotten], 0)).rejects.toThrow(/NOTE_FORGOTTEN/);

    expect(await store.readAll(0)).toStrictEqual([]);
  });

  it('should name the event that it reads and the application no longer declares', async () => {
    const { store } = await start();
    await store.append('s', [added(1)], 0);
    const { store: later } = await start({}, {});

    const [stored] = await store.readAll(0);
    const message = `Stored event NOTE_ADDED at position ${stored?.position} cannot be built`;
    await expect(later.read('s', 0)).rejects.toThrow(message);
    await expect(later.readAll(0)).rejects.toThrow(message);
  });

  it('should reject an event whose class declares no EVENT_NAME, and store nothing', async () => {
    class Nameless extends DomainEvent {
      constructor(metadata: IEventMetadata) {
        super(metadata);
      }
    }
    const { store } = await start();

    await expect(store.append('s', [new Nameless(added(1))], 0)).rejects.toThrow('Nameless declares no static EVENT_NAME');

    expect(await store.readAll(0)).toStrictEqual([]);
  });

  it('should store and load the aggregates of an EventSourcedRepository', async () => {
    class NoteId extends UuidValueObject {}
    class Notes extends EventSourcedAggregateRoot<NoteId> {
      readonly notes: unknown[] = [];

      add(note: string): void {
        const aggregateId = this.id.toPrimitives();
        const metadata = { occurredAt: new Date(), aggregateId, aggregateType: 'Notes', aggregateVersion: this.version + 1 };
        this.apply(new NoteAdded(generateEventMetadata(metadata), note, new Date()));
      }

      protected handleChange(event: DomainEvent): void {
        if (event instanceof NoteAdded) this.notes.push(event.note);
      }
    }
    const { store } = await start();
    const repository = new EventSourcedRepository<NoteId, Notes>({
      aggregateType: 'Notes',
      eventStore: store,
      create: (id) => new Notes(id),
    });
    const id = new NoteId('01890000-0000-7000-8000-000000000000');
    const notes = new Notes(id);
    notes.add('one');
    notes.add('two');
    await repository.save(notes);
    notes.add('three');
    await repository.save(notes);

    const loaded = await repository.findById(id);

    expect(loaded?.notes).toStrictEqual(['one', 'two', 'three']);
    expect(loaded?.version).toBe(3);
  });
});

describe('readAll', () => {
  it('should give the events of every stream in append order, after a position, exclusive', async () => {
    const { store } = await start();
    await store.append('b', [added(1, 'b1'), added(2, 'b2')], 0);
    await store.append('a', [added(1, 'a1')], 0);
    await store.append('b', range(3, 13).map((version) => added(version, `b${version}`)), 2);

    const all = await store.readAll(0);

    expect(all.map(({ event }) => (event as NoteAdded).note)).toStrictEqual(['b1', 'b2', 'a1', ...range(3, 13).map((n) => `b${n}`)]);
    expect(all.every(({ event }) => event instanceof NoteAdded)).toBe(true);
    const first = all[0]?.position ?? 0;
    expect(first).toBeGreaterThan(0);
    expect(all.map(({ position }) => position)).toStrictEqual(range(first, first + 13));
    expect(await store.readAll(first + 9)).toStrictEqual(all.slice(10));
    expect(await store.readAll(first + 12)).toStrictEqual([]);
  });

  it('should never let a reader skip an event whose transaction commits after a later append', async () => {
    const { store, unitOfWork } = await start();
    const slow = await heldRun(unitOfWork, () => store.append('slow', [added(1, 'slow')], 0));
    const fast = store.append('fast', [added(1, 'fast')], 0);
    await sleep(300);

    const before = await store.readAll(0);
    slow.end();
    await Promise.all([slow.done, fast]);
    const after = await store.readAll(before.at(-1)?.position ?? 0);

    expect([...before, ...after].map(({ event }) => (event as NoteAdded).note).sort()).toStrictEqual(['fast', 'slow']);
  });

  it('should give a reader that polls every event once, with more appends than the pool has connections', async () => {
    const { store, unitOfWork } = await start();
    const { store: reader } = await start();
    let writing = true;
    const writes = Promise.all(
      range(0, 40).map((n) =>
        unitOfWork.run(async () => {
          await sleep((n * 7) % 20);
          await store.append(`s-${n}`, [added(1, n), added(2, n)], 0);
          await sleep((n * 11) % 15);
        }),
      ),
    ).finally(() => {
      writing = false;
    });
    const seen: number[] = [];
    let position = 0;
    const poll = async () => {
      for (const stored of await reader.readAll(position)) {
        seen.push((stored.event as NoteAdded).note as number);
        position = stored.position;
      }
    };

    while (writing) await poll();
    await writes;
    await poll();

    expect(seen.sort((a, b) => a - b)).toStrictEqual(range(0, 40).flatMap((n) => [n, n]));
  }, 30_000);
});

describe('simultaneous appends', () => {
  it.each([0, 1])('should store one of two at version %s, and reject the other with VersionConflictException', async (version) => {
    const { store } = await start();
    if (version > 0) await store.append('s', [added(version)], 0);

    const results = await Promise.allSettled(['x', 'y'].map((note) => store.append('s', [added(version + 1, note)], version)));

    expect(results.map(({ status }) => status).sort()).toStrictEqual(['fulfilled', 'rejected']);
    const failure = results.find((result) => result.status === 'rejected')?.reason as unknown;
    expect(failure).toBeInstanceOf(VersionConflictException);
    expect(failure).toMatchObject({ storedVersion: version + 1, attemptedVersion: version });
    expect(versions(await store.read('s', 0))).toStrictEqual(range(1, version + 2));
  });

  it('should do the same when each append is in a unit of work', async () => {
    const { store, unitOfWork } = await start();
    const first = await heldRun(unitOfWork, () => store.append('s', [added(1, 'first')], 0));
    const second = unitOfWork.run(() => store.append('s', [added(1, 'second')], 0)).catch((error: unknown) => error);
    await sleep(100);
    first.end();
    await first.done;

    expect(await second).toBeInstanceOf(VersionConflictException);
    expect((await store.read('s', 0)).map((event) => (event as NoteAdded).note)).toStrictEqual(['first']);
  });
});

describe('inside a unit of work', () => {
  it('should commit the events with the data, and only then show them to others', async () => {
    const { em, store, unitOfWork } = await start();
    const { store: other } = await start();

    await unitOfWork.run(async () => {
      em.persist(em.create(Item, { id: 'i-1' }));
      await store.append('s', [added(1)], 0);
      await store.append('s', [added(2)], 1);
      expect(versions(await store.read('s', 0))).toStrictEqual([1, 2]);
      expect(await observer.em.fork({ disableContextResolution: true }).count(StoredEventEntity)).toBe(0);
    });

    expect(await observer.em.fork().count(Item)).toBe(1);
    expect(versions(await other.read('s', 0))).toStrictEqual([1, 2]);
  });

  it('should roll the append back with the work, and leave the stream free', async () => {
    const { em, store, unitOfWork } = await start();

    await expect(
      unitOfWork.run(async () => {
        await em.insert(Item, { id: 'i-1' });
        await store.append('s', [added(1)], 0);
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(await store.readAll(0)).toStrictEqual([]);
    expect(await observer.em.fork().count(Item)).toBe(0);
    await store.append('s', [added(1)], 0);
    expect(versions(await store.read('s', 0))).toStrictEqual([1]);
  });

  it('should store only one of two parallel appends of the same run, whole', async () => {
    const { store, unitOfWork } = await start();

    const results = await unitOfWork.run(() =>
      Promise.allSettled([store.append('s', [added(1, 'x')], 0), store.append('s', [added(1, 'y'), added(2, 'y')], 0)]),
    );

    expect(results.map(({ status }) => status)).toStrictEqual(['fulfilled', 'rejected']);
    const failure = results.find((result) => result.status === 'rejected')?.reason as unknown;
    expect(failure).toBeInstanceOf(VersionConflictException);
    expect(failure).toMatchObject({ storedVersion: 1, attemptedVersion: 0 });
    expect((await store.read('s', 0)).map((event) => (event as NoteAdded).note)).toStrictEqual(['x']);
  });

  it('should store one of two parallel appends inside em.transactional, and reject the other', async () => {
    const { em, store } = await start();

    const results = await em.transactional(() =>
      Promise.allSettled(['x', 'y'].map((note) => store.append('s', [added(1, note)], 0))),
    );

    expect(results.map(({ status }) => status)).toStrictEqual(['fulfilled', 'rejected']);
    expect((await store.read('s', 0)).map((event) => (event as NoteAdded).note)).toStrictEqual(['x']);
  });

  it('should roll the append back with the em.transactional of the application', async () => {
    const { em, store } = await start();

    await expect(
      em.transactional(async () => {
        await store.append('s', [added(1)], 0);
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(await store.readAll(0)).toStrictEqual([]);
  });

  it('should keep the em.transactional usable after a database error that it catches', async () => {
    const { em, store } = await start();

    await em.transactional(async () => {
      await store.append('s', [added(1)], 0);
      await expect(store.append('nul \u0000', [added(1)], 0)).rejects.toThrow();
      await store.append('s', [added(2)], 1);
    });

    expect(versions(await store.read('s', 0))).toStrictEqual([1, 2]);
  });

  it('should not hold other appends back with an append without events', async () => {
    const { store, unitOfWork } = await start();
    const held = await heldRun(unitOfWork, () => store.append('s', [], 0));

    try {
      await store.append('other', [added(1)], 0);
    } finally {
      held.end();
      await held.done;
    }
  }, 5_000);

  it('should commit on its own an append that outlives its unit of work', async () => {
    const { store, unitOfWork } = await start();
    let end = (): void => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    let late: Promise<void> = Promise.resolve();

    await unitOfWork.run(async () => {
      late = ended.then(() => store.append('s', [added(1)], 0));
    });
    end();
    await late;

    expect(versions(await store.read('s', 0))).toStrictEqual([1]);
  });

  it('should let the work go on after a conflict that it catches', async () => {
    const { store, unitOfWork } = await start();
    await store.append('s', [added(1)], 0);

    await unitOfWork.run(async () => {
      await expect(store.append('s', [added(1)], 0)).rejects.toBeInstanceOf(VersionConflictException);
      await store.append('s', [added(2)], 1);
    });

    expect(versions(await store.read('s', 0))).toStrictEqual([1, 2]);
  });
});

describe('the table', () => {
  it('should be named in the error when it is missing', async () => {
    const { store } = await start({ schema: 'empty' });

    await expect(store.append('s', [added(1)], 0)).rejects.toThrow(/relation "empty.stored_events" does not exist/);
    await expect(store.readAll(0)).rejects.toThrow(/relation "empty.stored_events" does not exist/);
  });

  it('should follow the schema of MikroORM, and keep its columns under another naming strategy', async () => {
    class PrefixedColumns extends UnderscoreNamingStrategy {
      override propertyToColumnName(property: string): string {
        return `c_${super.propertyToColumnName(property)}`;
      }
    }
    const overrides = { schema: 'tenant', namingStrategy: PrefixedColumns };
    const tenant = await MikroORM.init(options(overrides));
    await tenant.schema.create();
    await tenant.close(true);
    const { store } = await start(overrides);

    await store.append('s', [added(1)], 0);

    expect(versions(await store.read('s', 0))).toStrictEqual([1]);
    expect(await store.readAll(0)).toHaveLength(1);
    expect(await observer.em.fork().count(StoredEventEntity)).toBe(0);
  });
});

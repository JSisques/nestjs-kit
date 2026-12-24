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
import { EventSourcedRepository, UnitOfWorkNotActiveException } from '@jsisques/ddd-kit/infrastructure';
import { MikroORM } from '@mikro-orm/core';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { DataSource, EntitySchema, type DataSourceOptions } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import * as mikroOrm from '../mikro-orm/index.js';
import {
  EVENT_STORE,
  StoredEventEntity,
  TypeOrmPersistenceModule,
  TypeOrmUnitOfWork,
  UNIT_OF_WORK,
  type EventFactories,
} from './index.js';

class NoteAdded extends DomainEvent {
  static readonly EVENT_NAME = 'NOTE_ADDED';

  constructor(
    metadata: IEventMetadata,
    readonly note: unknown,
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

const eventsOfTheApplication: EventFactories = {
  NOTE_ADDED: (stored) => new NoteAdded(stored, stored.note),
};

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
  entities?: EntitySchema[];
  extra?: { options: string };
}

const options = (overrides: IOverrides = {}): DataSourceOptions => ({
  type: 'postgres',
  url: container.getConnectionUri(),
  entities: [Item, StoredEventEntity],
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
  for (const entity of [Item, StoredEventEntity] as EntitySchema[]) await observer.manager.clear(entity);
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const start = async (overrides?: IOverrides, events = eventsOfTheApplication) => {
  const app = await Test.createTestingModule({
    imports: [TypeOrmModule.forRoot(options(overrides)), TypeOrmPersistenceModule.forRoot({ events })],
  }).compile();
  apps.push(app);
  await app.init();
  const unitOfWork = app.get<TypeOrmUnitOfWork>(UNIT_OF_WORK);
  return {
    store: app.get<IEventStore>(EVENT_STORE),
    unitOfWork,
    insert: async (id: string) => void (await unitOfWork.manager.insert(Item, { id })),
  };
};

/** The event store of `/mikro-orm`, over the same database. */
const startMikroOrm = async (schema?: string) => {
  const orm = await MikroORM.init({
    driver: PostgreSqlDriver,
    clientUrl: container.getConnectionUri(),
    entities: [mikroOrm.StoredEventEntity],
    ...(schema === undefined ? {} : { schema }),
  });
  apps.push(orm);
  const unitOfWork = new mikroOrm.MikroOrmUnitOfWork(orm);
  return { store: new mikroOrm.MikroOrmEventStore(orm.em, unitOfWork, eventsOfTheApplication), unitOfWork };
};

/** Creates the tables of `overrides`, in a schema of its own. */
const createSchema = async (name: string, overrides: IOverrides): Promise<void> => {
  await observer.query(`create schema "${name}"`);
  const own = await new DataSource(options(overrides)).initialize();
  await own.synchronize();
  await own.destroy();
};

const added = (version: number, note: unknown = version) =>
  new NoteAdded(
    generateEventMetadata({ occurredAt: new Date(1_000 * version), aggregateId: 'a', aggregateType: 'Note', aggregateVersion: version }),
    note,
  );

const versions = (events: readonly DomainEvent[]) => events.map(({ aggregateVersion }) => aggregateVersion);

const notes = async (store: IEventStore) => (await store.readAll(0)).map(({ event }) => (event as NoteAdded).note);

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, n) => from + n);

const items = async () => (await observer.manager.find(Item, { order: { id: 'ASC' } })).map(({ id }) => id);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A run that stops after `work` until `end` is called. */
const heldRun = async (unitOfWork: { run(work: () => Promise<void>): Promise<void> }, work: () => Promise<void>) => {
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
  it('should give back each event as an instance of its class, with its date, ? $1 and U+0000', async () => {
    const { store } = await start();
    const event = added(1, { z: 'nul \u0000', a: ["?'\\ $1 ??::regclass"] });

    await store.append('s ? $1', [event], 0);

    const [read] = await store.read('s ? $1', 0);
    expect(read).toBeInstanceOf(NoteAdded);
    expect(read).toStrictEqual(event);
    expect(read?.occurredAt).toBeInstanceOf(Date);
    const [stored] = await store.readAll(0);
    expect(stored?.event).toStrictEqual(event);
    expect(stored?.position).toBeTypeOf('number');
    expect(await store.readAll(stored?.position ?? 0)).toStrictEqual([]);
  });

  it('should store many events of one append in order', async () => {
    const { store } = await start();

    await store.append('s', range(1, 20_001).map((version) => added(version)), 0);

    expect(versions(await store.read('s', 0))).toStrictEqual(range(1, 20_001));
    expect(versions(await store.read('s', 19_999))).toStrictEqual([19_999, 20_000]);
  }, 30_000);

  it('should reject an event that the application did not declare, and name the module', async () => {
    const { store } = await start();
    const { aggregateId, aggregateType, occurredAt } = added(2);
    const forgotten = new NoteForgotten(generateEventMetadata({ occurredAt, aggregateId, aggregateType, aggregateVersion: 2 }));

    await expect(store.append('s', [added(1), forgotten], 0)).rejects.toThrow(
      'Event NOTE_FORGOTTEN is not in the events of TypeOrmPersistenceModule',
    );

    expect(await store.readAll(0)).toStrictEqual([]);
  });

  it('should name the event that it reads and the application no longer declares', async () => {
    const { store } = await start();
    await store.append('s', [added(1)], 0);
    const { store: later } = await start({}, {});

    const [stored] = await store.readAll(0);

    await expect(later.read('s', 0)).rejects.toMatchObject({
      message: `Stored event NOTE_ADDED at position ${stored?.position} cannot be built`,
      cause: new Error('Event NOTE_ADDED is not in the events of TypeOrmPersistenceModule'),
    });
  });

  it('should store and load the aggregates of an EventSourcedRepository', async () => {
    class NoteId extends UuidValueObject {}
    class Notes extends EventSourcedAggregateRoot<NoteId> {
      readonly notes: unknown[] = [];

      add(note: string): void {
        const aggregateId = this.id.toPrimitives();
        const metadata = { occurredAt: new Date(), aggregateId, aggregateType: 'Notes', aggregateVersion: this.version + 1 };
        this.apply(new NoteAdded(generateEventMetadata(metadata), note));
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
    const aggregate = new Notes(id);
    aggregate.add('one');
    aggregate.add('two');
    await repository.save(aggregate);
    aggregate.add('three');
    await repository.save(aggregate);

    const loaded = await repository.findById(id);

    expect(loaded?.notes).toStrictEqual(['one', 'two', 'three']);
    expect(loaded?.version).toBe(3);
  });
});

describe('with a unit of work', () => {
  it('should commit the events with the data of the run, and only then show them to others', async () => {
    const { store, unitOfWork, insert } = await start();
    const { store: other } = await start();

    await unitOfWork.run(async () => {
      await insert('i-1');
      await store.append('s', [added(1)], 0);
      await store.append('s', [added(2)], 1);
      expect(versions(await store.read('s', 0))).toStrictEqual([1, 2]);
      expect(await observer.manager.count(StoredEventEntity)).toBe(0);
    });

    expect(await items()).toStrictEqual(['i-1']);
    expect(versions(await other.read('s', 0))).toStrictEqual([1, 2]);
  });

  it('should roll the append back with the work, and leave the stream free', async () => {
    const { store, unitOfWork, insert } = await start();

    await expect(
      unitOfWork.run(async () => {
        await insert('i-1');
        await store.append('s', [added(1)], 0);
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(await store.readAll(0)).toStrictEqual([]);
    expect(await items()).toStrictEqual([]);
    await store.append('s', [added(1)], 0);
    expect(versions(await store.read('s', 0))).toStrictEqual([1]);
  });

  it('should reject the reads of code that outlived its run', async () => {
    const { store, unitOfWork } = await start();
    let end = (): void => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    let late: Promise<unknown>[] = [];

    await unitOfWork.run(() => {
      late = [ended.then(() => store.read('s-1', 1)), ended.then(() => store.readAll(0))];
    });
    end();

    for (const read of late) await expect(read).rejects.toThrow(UnitOfWorkNotActiveException);
  });

  it('should commit on its own an append that outlived its run', async () => {
    const { store, unitOfWork } = await start();
    let end = (): void => {};
    const ended = new Promise<void>((resolve) => {
      end = resolve;
    });
    let late: Promise<void> = Promise.resolve();

    await unitOfWork.run(() => {
      late = ended.then(() => store.append('s', [added(1)], 0));
    });
    end();
    await late;

    expect(versions(await store.read('s', 0))).toStrictEqual([1]);
  });

  it('should let a command go on after a conflict that it catches, and commit it', async () => {
    const { store, unitOfWork, insert } = await start();
    await store.append('s', [added(1)], 0);

    await unitOfWork.run(async () => {
      await insert('before');
      await expect(store.append('s', [added(1)], 0)).rejects.toBeInstanceOf(VersionConflictException);
      await insert('after');
      await store.append('s', [added(2)], 1);
    });

    expect(await items()).toStrictEqual(['after', 'before']);
    expect(versions(await store.read('s', 0))).toStrictEqual([1, 2]);
  });

  it('should store only one of two parallel appends of the same run, and commit it', async () => {
    const { store, unitOfWork } = await start();

    const results = await unitOfWork.run(() =>
      Promise.allSettled(['x', 'y'].map((note) => store.append('s', [added(1, note)], 0))),
    );

    expect(results.map(({ status }) => status)).toStrictEqual(['fulfilled', 'rejected']);
    expect(await notes(store)).toStrictEqual(['x']);
  });
});

describe('concurrent appends', () => {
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

  it('should give a reader that polls every event once, with appends of different duration', async () => {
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

describe('in a schema of its own', () => {
  const inSchema = (schema: string): EntitySchema => new EntitySchema({ ...StoredEventEntity.options, schema });

  it.each([
    ['of the DataSource', 'tenant', { schema: 'tenant' }],
    ['of the entity', 'apart', { entities: [Item, inSchema('apart')] }],
    ['in the search_path', 'searched', { extra: { options: '-c search_path=searched' } }],
  ])('should use the table of the schema %s, and exclude the appends of /mikro-orm', async (_name, schema, overrides) => {
    await createSchema(schema, overrides);
    const typed = await start(overrides);
    const mikro = await startMikroOrm(schema);

    for (const [first, second, stream] of [
      [typed, mikro, 'typed-first'],
      [mikro, typed, 'mikro-first'],
    ] as const) {
      const held = await heldRun(first.unitOfWork, () => first.store.append(stream, [added(1, stream)], 0));
      let appended = false;
      const waiting = second.store.append(`${stream}-second`, [added(1, `${stream}-second`)], 0).then(() => {
        appended = true;
      });
      await sleep(300);
      const whileHeld = appended;
      held.end();
      await Promise.all([held.done, waiting]);
      expect(whileHeld).toBe(false);
    }

    const all = ['typed-first', 'typed-first-second', 'mikro-first', 'mikro-first-second'];
    expect(await notes(typed.store)).toStrictEqual(all);
    expect(await notes(mikro.store)).toStrictEqual(all);
    expect(await observer.manager.count(StoredEventEntity)).toBe(0);
  });
});

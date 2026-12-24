import 'reflect-metadata';

import { Command, type ICommandBus, type ICommandHandler } from '@jsisques/ddd-kit/application';
import { UnitOfWorkNotActiveException } from '@jsisques/ddd-kit/infrastructure';
import { Inject } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { InjectRepository, TypeOrmModule } from '@nestjs/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { DataSource, EntitySchema, type DataSourceOptions, type EntityManager, type Repository } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { COMMAND_BUS, CommandHandler, CqrsModule } from '../cqrs/index.js';
import { TypeOrmPersistenceModule, TypeOrmUnitOfWork, UNIT_OF_WORK, UNIT_OF_WORK_MIDDLEWARE } from './index.js';

interface IItem {
  id: string;
  name: string;
}

const Item = new EntitySchema<IItem>({
  name: 'Item',
  columns: { id: { type: 'text', primary: true }, name: { type: 'text' } },
});

class Work extends Command<unknown> {
  constructor(readonly work: (injected: Repository<IItem>) => unknown) {
    super();
  }
}

@CommandHandler(Work)
class WorkHandler implements ICommandHandler<Work> {
  constructor(
    @InjectRepository(Item) private readonly injected: Repository<IItem>,
    @Inject(UNIT_OF_WORK) readonly unitOfWork: TypeOrmUnitOfWork,
  ) {}

  readonly execute = async (command: Work) => command.work(this.injected);
}

const deferred = () => {
  let resolve = (): void => {};
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

let container: StartedPostgreSqlContainer;
// A second DataSource, with its own connections: it only sees what is committed.
let observer: DataSource;
const apps: { close(): Promise<void> }[] = [];

const options = (): DataSourceOptions => ({ type: 'postgres', url: container.getConnectionUri(), entities: [Item] });

const committed = async () =>
  (await observer.manager.find(Item, { order: { id: 'ASC' } })).map(({ id, name }) => `${id}:${name}`);

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18-alpine').start();
  observer = await new DataSource({ ...options(), synchronize: true }).initialize();
}, 300_000);

afterAll(async () => {
  await observer?.destroy();
  await container?.stop();
});

beforeEach(async () => {
  await observer.manager.clear(Item);
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const start = async () => {
  const app = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot(options()),
      TypeOrmModule.forFeature([Item]),
      TypeOrmPersistenceModule.forRoot(),
      CqrsModule.forRoot({ observability: false, commandMiddlewares: [UNIT_OF_WORK_MIDDLEWARE] }),
    ],
    providers: [WorkHandler],
  }).compile();
  apps.push(app);
  await app.init();
  const commands = app.get<ICommandBus>(COMMAND_BUS);
  const unit = app.get<TypeOrmUnitOfWork>(UNIT_OF_WORK);
  return {
    unit,
    dataSource: app.get(DataSource),
    command: (work: Work['work']) => commands.dispatch(new Work(work)),
    insert: async (id: string, name = id) => void (await unit.manager.insert(Item, { id, name })),
  };
};

describe('command', () => {
  it('should commit what the handler wrote through the manager of the unit of work', async () => {
    const { command, insert } = await start();

    await expect(
      command(async () => {
        await insert('a');
        expect(await committed()).toStrictEqual([]);
        return 'done';
      }),
    ).resolves.toBe('done');

    expect(await committed()).toStrictEqual(['a:a']);
  });

  it('should roll everything back and rethrow the error', async () => {
    const { command, insert } = await start();
    const failure = new Error('failed');

    await expect(
      command(async () => {
        await insert('a');
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(await committed()).toStrictEqual([]);
  });

  it('should keep the uncommitted changes of concurrent commands apart', async () => {
    const { command, insert, unit } = await start();
    const inserted = [deferred(), deferred()] as const;
    const counted = [deferred(), deferred()] as const;

    const run = (own: 0 | 1, other: 0 | 1) =>
      command(async () => {
        await insert(`c${own}`);
        inserted[own].resolve();
        await inserted[other].promise;
        const others = await unit.manager.countBy(Item, { id: `c${other}` });
        // Neither commits until both have counted: what is committed is visible to the other one.
        counted[own].resolve();
        await counted[other].promise;
        expect(others).toBe(0);
      });
    await Promise.all([run(0, 1), run(1, 0)]);

    expect(await committed()).toStrictEqual(['c0:c0', 'c1:c1']);
  });

  it('should not cover a repository injected by @nestjs/typeorm, as the README warns', async () => {
    const { command } = await start();

    await command(async (injected) => {
      await injected.insert({ id: 'a', name: 'a' });
      throw new Error('failed');
    }).catch(() => {});

    expect(await committed()).toStrictEqual(['a:a']);
  });
});

describe('manager', () => {
  it('should be that of the DataSource outside a run, and after it', async () => {
    const { unit, dataSource, insert } = await start();

    expect(unit.manager).toBe(dataSource.manager);
    await unit.run(() => {
      expect(unit.manager).not.toBe(dataSource.manager);
    });
    expect(unit.manager).toBe(dataSource.manager);
    await insert('a');

    expect(await committed()).toStrictEqual(['a:a']);
  });

  it('should throw in code that outlived its run, whose writes would commit on their own', async () => {
    const { command, insert } = await start();
    const gate = deferred();
    let late: Promise<unknown> = Promise.resolve();

    await command(() => {
      late = gate.promise.then(() => insert('late'));
      late.catch(() => {});
      throw new Error('failed');
    }).catch(() => {});
    gate.resolve();

    await expect(late).rejects.toThrow(UnitOfWorkNotActiveException);
    expect(await committed()).toStrictEqual([]);
  });
});

// PostgreSQL aborts a transaction when a statement fails, and answers its COMMIT with a silent rollback,
// which TypeORM takes for a commit.
describe('failed statement that the work catches', () => {
  const repeat = (em: EntityManager) => em.insert(Item, { id: 'taken', name: 'again' }).catch(() => {});

  it('should reject the run and drop its actions', async () => {
    const { command, unit, insert } = await start();
    await observer.manager.insert(Item, { id: 'taken', name: 'first' });
    const actions: string[] = [];

    const run = command(async () => {
      await insert('lost');
      unit.afterCommit(async () => void actions.push('published'));
      await repeat(unit.manager);
      return 'success';
    });

    await expect(run).rejects.toThrow(/transaction is aborted/i);
    expect(actions).toStrictEqual([]);
    expect(await committed()).toStrictEqual(['taken:first']);
  });

  it('should store nothing that is written after a nested run that could not start', async () => {
    const { command, unit, insert } = await start();
    await observer.manager.insert(Item, { id: 'taken', name: 'first' });

    const run = command(async () => {
      await repeat(unit.manager);
      await unit.run(() => {}).catch(() => {});
      await insert('late');
    });

    await expect(run).rejects.toThrow(/transaction is aborted/i);
    expect(await committed()).toStrictEqual(['taken:first']);
  });

  it('should commit the outer changes when the failure stays inside a nested run', async () => {
    const { command, unit, insert } = await start();
    await observer.manager.insert(Item, { id: 'taken', name: 'first' });

    await command(async () => {
      await insert('kept');
      await expect(unit.run(() => repeat(unit.manager))).rejects.toThrow(/transaction is aborted/i);
      await insert('later');
    });

    expect(await committed()).toStrictEqual(['kept:kept', 'later:later', 'taken:first']);
  });

  it('should return its connection to the pool', async () => {
    const { command, unit, insert } = await start();
    await observer.manager.insert(Item, { id: 'taken', name: 'first' });

    // More than the 10 connections of the pool.
    for (let i = 0; i < 12; i++) await command(() => repeat(unit.manager)).catch(() => {});
    await command(() => insert('next'));

    expect(await committed()).toStrictEqual(['next:next', 'taken:first']);
  });
});

describe('nested run', () => {
  it('should commit its changes with the outer ones, and see them', async () => {
    const { command, unit, insert } = await start();

    await command(async () => {
      await insert('a');
      await unit.run(async () => {
        await unit.manager.update(Item, { id: 'a' }, { name: 'renamed' });
        await insert('b');
      });
      expect(await committed()).toStrictEqual([]);
    });

    expect(await committed()).toStrictEqual(['a:renamed', 'b:b']);
  });

  it('should discard only its own changes when it fails and the outer work catches', async () => {
    const { command, unit, insert } = await start();

    await command(async () => {
      await insert('outer');
      await expect(
        unit.run(async () => {
          await insert('inner');
          throw new Error('inner failed');
        }),
      ).rejects.toThrow('inner failed');
      await insert('later');
    });

    expect(await committed()).toStrictEqual(['later:later', 'outer:outer']);
  });

  it('should be discarded when the outer work fails after it succeeded', async () => {
    const { command, unit, insert } = await start();

    await expect(
      command(async () => {
        await unit.run(() => insert('inner'));
        throw new Error('outer failed');
      }),
    ).rejects.toThrow('outer failed');

    expect(await committed()).toStrictEqual([]);
  });

  it('should reject a second nested run while the first runs, and still commit the first', async () => {
    const { command, unit, insert } = await start();
    const gate = deferred();

    await command(async () => {
      const first = unit.run(async () => {
        await gate.promise;
        await insert('first');
      });
      await expect(unit.run(() => insert('second'))).rejects.toThrow(/await/i);
      gate.resolve();
      await first;
      await unit.run(() => insert('third'));
    });

    expect(await committed()).toStrictEqual(['first:first', 'third:third']);
  });

  it('should reject and discard a run that ends after the outer work settled', async () => {
    const { command, unit, insert } = await start();
    const written = deferred();
    const gate = deferred();
    let inner: Promise<unknown> = Promise.resolve();

    await command(async () => {
      await insert('outer');
      inner = unit.run(async () => {
        await insert('inner');
        written.resolve();
        await gate.promise;
      });
      // Attached now: the rejection comes before the test reads it.
      inner.catch(() => {});
      await written.promise;
      setImmediate(gate.resolve);
    });

    await expect(inner).rejects.toThrow(UnitOfWorkNotActiveException);
    expect(await committed()).toStrictEqual(['outer:outer']);
  });

  it('should commit on its own a run started by code that outlived an earlier run', async () => {
    const { command, unit, insert } = await start();
    const gate = deferred();
    let next: Promise<unknown> = Promise.resolve();

    await command(() => {
      next = gate.promise.then(() => unit.run(() => insert('next')));
    });
    gate.resolve();
    await next;

    expect(await committed()).toStrictEqual(['next:next']);
  });
});

describe('afterCommit', () => {
  it('should run the actions in order, outside the transaction, once the row is visible to another connection', async () => {
    const { command, unit, dataSource, insert } = await start();
    const log: unknown[] = [];

    await command(async () => {
      await insert('a');
      unit.afterCommit(async () => void log.push(await committed(), unit.manager === dataSource.manager));
      unit.afterCommit(async () => void log.push('second'));
    });

    expect(log).toStrictEqual([['a:a'], true, 'second']);
  });

  it('should drop the actions of a failed run, also of a nested one', async () => {
    const { command, unit } = await start();
    const log: string[] = [];
    const fail = (name: string) => () => {
      unit.afterCommit(async () => void log.push(name));
      throw new Error('failed');
    };

    await command(fail('failed')).catch(() => {});
    await command(async () => {
      await unit.run(fail('nested')).catch(() => {});
      unit.afterCommit(async () => void log.push('outer'));
    });

    expect(log).toStrictEqual(['outer']);
  });
});

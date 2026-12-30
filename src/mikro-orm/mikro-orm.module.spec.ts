import 'reflect-metadata';

import {
  Command,
  currentExecutionContext,
  Query,
  type ICommandBus,
  type ICommandHandler,
  type IEventBus,
  type IEventHandler,
  type IQueryBus,
  type IQueryHandler,
} from '@jsisques/ddd-kit/application';
import { DomainEvent, generateEventMetadata } from '@jsisques/ddd-kit/domain';
import { UnitOfWorkNotActiveException } from '@jsisques/ddd-kit/infrastructure';
import { defineEntity, EntityManager, MikroORM, p } from '@mikro-orm/core';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { Controller, Get, Inject, Module, type ModuleMetadata } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ContextModule } from '../context/index.js';
import { COMMAND_BUS, CommandHandler, CqrsModule, EVENT_BUS, EventHandler, QUERY_BUS, QueryHandler } from '../cqrs/index.js';
import {
  ENTITY_MANAGER_MIDDLEWARE,
  MikroOrmPersistenceModule,
  MikroOrmUnitOfWork,
  UNIT_OF_WORK,
  UNIT_OF_WORK_MIDDLEWARE,
} from './index.js';

const Item = defineEntity({
  name: 'Item',
  properties: { id: p.string().primary(), name: p.string() },
});

class Work extends Command<unknown> {
  constructor(readonly work: () => unknown) {
    super();
  }
}

class Ask extends Query<unknown> {
  constructor(readonly work: () => unknown) {
    super();
  }
}

class Happened extends DomainEvent<{ readonly work: () => Promise<void> }> {
  static readonly EVENT_NAME = 'happened';
}

const happened = (work: () => Promise<void>) =>
  new Happened(generateEventMetadata({ occurredAt: new Date(), aggregateId: 'i-1', aggregateType: 'Item', aggregateVersion: 1 }), { work });

@CommandHandler(Work)
class WorkHandler implements ICommandHandler<Work> {
  readonly execute = async (command: Work) => command.work();
}

@QueryHandler(Ask)
class AskHandler implements IQueryHandler<Ask> {
  readonly execute = async (query: Ask) => query.work();
}

@EventHandler(Happened)
class HappenedHandler implements IEventHandler<Happened> {
  readonly handle = async (event: Happened) => event.data.work();
}

const deferred = () => {
  let resolve = (): void => {};
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

let container: StartedPostgreSqlContainer;
// A second ORM, with its own connections: it only sees what is committed.
let observer: MikroORM;
const apps: { close(): Promise<void> }[] = [];

const options = () => ({ driver: PostgreSqlDriver, clientUrl: container.getConnectionUri(), entities: [Item] });

const committed = async () =>
  (await observer.em.fork().find(Item, {}, { orderBy: { id: 'asc' } })).map(({ id, name }) => `${id}:${name}`);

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
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const imports = (middlewares = true): NonNullable<ModuleMetadata['imports']> => [
  MikroOrmModule.forRoot(options()),
  MikroOrmPersistenceModule.forRoot(),
  CqrsModule.forRoot({
    observability: false,
    commandMiddlewares: [UNIT_OF_WORK_MIDDLEWARE],
    ...(middlewares && { queryMiddlewares: [ENTITY_MANAGER_MIDDLEWARE], eventMiddlewares: [ENTITY_MANAGER_MIDDLEWARE] }),
  }),
];

const start = async (middlewares = true) => {
  const app = await Test.createTestingModule({
    imports: imports(middlewares),
    providers: [WorkHandler, AskHandler, HappenedHandler],
  }).compile();
  apps.push(app);
  await app.init();
  const commands = app.get<ICommandBus>(COMMAND_BUS);
  const em = app.get(EntityManager);
  const unit = app.get<MikroOrmUnitOfWork>(UNIT_OF_WORK);
  return {
    em,
    unit,
    queries: app.get<IQueryBus>(QUERY_BUS),
    events: app.get<IEventBus>(EVENT_BUS),
    command: (work: () => unknown) => commands.dispatch(new Work(work)),
    insert: async (id: string, name = id) => {
      em.persist(em.create(Item, { id, name }));
      await em.flush();
    },
    rename: async (id: string, name: string) => {
      (await em.findOneOrFail(Item, id)).name = name;
    },
    add: (id: string, name = id) => void em.persist(em.create(Item, { id, name })),
  };
};

describe('command', () => {
  it('should commit what the handler changed through the injected EntityManager, without a flush', async () => {
    const { command, add } = await start();

    await expect(
      command(() => {
        add('a');
        return 'done';
      }),
    ).resolves.toBe('done');

    expect(await committed()).toStrictEqual(['a:a']);
  });

  it('should roll everything back, also what was flushed, and rethrow the error', async () => {
    const { command, insert, add } = await start();
    const failure = new Error('failed');

    await expect(
      command(async () => {
        await insert('a');
        add('b');
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(await committed()).toStrictEqual([]);
  });

  it('should keep the uncommitted changes and the identity map of concurrent commands apart', async () => {
    const { command, insert, em } = await start();
    await command(() => insert('shared'));
    const inserted = [deferred(), deferred()] as const;
    const counted = [deferred(), deferred()] as const;
    const seen: unknown[] = [];

    const run = (own: 0 | 1) =>
      command(async () => {
        await insert(`c${own}`);
        inserted[own].resolve();
        await inserted[own === 0 ? 1 : 0].promise;
        seen[own] = await em.findOneOrFail(Item, 'shared');
        const others = await em.count(Item, { id: `c${own === 0 ? 1 : 0}` });
        // Neither commits until both have counted: what is committed is visible to the other one.
        counted[own].resolve();
        await counted[own === 0 ? 1 : 0].promise;
        expect(others).toBe(0);
      });
    await Promise.all([run(0), run(1)]);

    expect(seen[0]).not.toBe(seen[1]);
    expect(await committed()).toStrictEqual(['c0:c0', 'c1:c1', 'shared:shared']);
  });
});

// PostgreSQL aborts a transaction when a statement fails, and answers its COMMIT with a silent rollback.
// MikroORM rejects it from 7.2.6, which is why the kit asks for that version (ADR-0011).
describe('failed statement that the work catches', () => {
  it.each([
    [
      'its own insert',
      async (em: EntityManager) => {
        await em.insert(Item, { id: 'taken', name: 'again' }).catch(() => {});
      },
    ],
    [
      'its own flush',
      async (em: EntityManager) => {
        em.persist(em.create(Item, { id: 'taken', name: 'again' }));
        await em.flush().catch(() => {});
      },
    ],
    [
      'the flush before a nested run',
      async (em: EntityManager, unit: MikroOrmUnitOfWork) => {
        em.persist(em.create(Item, { id: 'taken', name: 'again' }));
        await unit.run(() => {}).catch(() => {});
      },
    ],
  ])('should reject the run, and drop its actions, after %s', async (_name, fail) => {
    const { command, em, unit, insert } = await start();
    await observer.em.fork().insert(Item, { id: 'taken', name: 'first' });
    const actions: string[] = [];

    const run = command(async () => {
      await insert('lost');
      unit.afterCommit(async () => void actions.push('published'));
      await fail(em, unit);
      return 'success';
    });

    await expect(run).rejects.toThrow(/transaction (is|was) aborted/i);
    expect(actions).toStrictEqual([]);
    expect(await committed()).toStrictEqual(['taken:first']);
  });

  it('should commit the outer changes when the failure stays inside a nested run', async () => {
    const { command, em, unit, insert } = await start();
    await observer.em.fork().insert(Item, { id: 'taken', name: 'first' });

    await command(async () => {
      await insert('kept');
      await unit.run(() => em.insert(Item, { id: 'taken', name: 'again' })).catch(() => {});
    });

    expect(await committed()).toStrictEqual(['kept:kept', 'taken:first']);
  });
});

describe('nested run', () => {
  it('should commit its changes with the outer ones, and see what the outer work has not flushed', async () => {
    const { command, unit, add, rename } = await start();

    await command(async () => {
      add('a');
      await unit.run(async () => {
        await rename('a', 'renamed');
        add('b');
      });
      expect(await committed()).toStrictEqual([]);
    });

    expect(await committed()).toStrictEqual(['a:renamed', 'b:b']);
  });

  it('should discard only its own changes when it fails and the outer work catches', async () => {
    const { command, unit, insert, add, rename } = await start();
    await command(() => insert('loaded'));

    await command(async () => {
      await rename('loaded', 'outer');
      add('pending');
      await expect(
        unit.run(async () => {
          await rename('loaded', 'inner');
          await rename('pending', 'inner');
          await insert('flushed');
          add('unflushed');
          throw new Error('inner failed');
        }),
      ).rejects.toThrow('inner failed');
      add('later');
    });

    expect(await committed()).toStrictEqual(['later:later', 'loaded:outer', 'pending:pending']);
  });

  it('should be discarded when the outer work fails after it succeeded', async () => {
    const { command, unit, add } = await start();

    await expect(
      command(async () => {
        await unit.run(() => add('inner'));
        throw new Error('outer failed');
      }),
    ).rejects.toThrow('outer failed');

    expect(await committed()).toStrictEqual([]);
  });

  it('should reject a second nested run while the first runs, and still commit the first', async () => {
    const { command, unit, add } = await start();
    const gate = deferred();

    await command(async () => {
      const first = unit.run(async () => {
        await gate.promise;
        add('first');
      });
      await expect(unit.run(() => add('second'))).rejects.toThrow(/await/i);
      gate.resolve();
      await first;
      await unit.run(() => add('third'));
    });

    expect(await committed()).toStrictEqual(['first:first', 'third:third']);
  });

  it('should reject and discard a run that ends after the outer work settled', async () => {
    const { command, unit, insert } = await start();
    const flushed = deferred();
    const gate = deferred();
    let inner: Promise<unknown> = Promise.resolve();

    const outer = command(async () => {
      await insert('outer');
      inner = unit.run(async () => {
        await insert('inner');
        flushed.resolve();
        await gate.promise;
      });
      // Attached now: the rejection comes before the test reads it.
      inner.catch(() => {});
      await flushed.promise;
      setImmediate(gate.resolve);
    });

    await outer;
    await expect(inner).rejects.toThrow(UnitOfWorkNotActiveException);
    expect(await committed()).toStrictEqual(['outer:outer']);
  });

  it.each(['succeeded', 'failed'])('should join the run still open when the nested one that started the code has %s', async (outcome) => {
    const { command, unit, add } = await start();
    const gate = deferred();

    await expect(
      command(async () => {
        let next: Promise<unknown> = Promise.resolve();
        await unit
          .run(() => {
            next = gate.promise.then(() => unit.run(() => add('next')));
            if (outcome === 'failed') throw new Error('inner failed');
          })
          .catch(() => {});
        gate.resolve();
        await next;
        throw new Error('outer failed');
      }),
    ).rejects.toThrow('outer failed');

    expect(await committed()).toStrictEqual([]);
  });

  it('should reject a second run while the first runs inside em.transactional, and still commit the first', async () => {
    const { em, unit, insert } = await start();

    const results = await em.transactional(async () => {
      const parallel = await Promise.allSettled([unit.run(() => insert('a')), unit.run(() => insert('b'))]);
      await unit.run(() => insert('c'));
      return parallel;
    });

    expect(results).toMatchObject([
      { status: 'fulfilled' },
      { status: 'rejected', reason: { message: expect.stringContaining('await it before starting another one') as unknown } },
    ]);
    expect(await committed()).toStrictEqual(['a:a', 'c:c']);
  });

  it('should commit on its own a run started by code that outlived an em.transactional inside a run', async () => {
    const { em, unit, insert } = await start();
    const ended = deferred();
    let late: Promise<void> = Promise.resolve();

    await unit.run(() =>
      em.transactional(async () => {
        late = ended.promise.then(() => unit.run(() => insert('late')));
      }),
    );
    ended.resolve();
    await late;

    expect(await committed()).toStrictEqual(['late:late']);
  });

  it('should commit on its own a run started by code that outlived an earlier run', async () => {
    const { command, unit, add } = await start();
    const gate = deferred();
    let next: Promise<unknown> = Promise.resolve();

    await command(() => {
      next = gate.promise.then(() => unit.run(() => add('next')));
    });
    gate.resolve();
    await next;

    expect(await committed()).toStrictEqual(['next:next']);
  });
});

describe('afterCommit', () => {
  it('should run the actions in order, one by one, once the row is visible to another connection', async () => {
    const { command, unit, add } = await start();
    const log: unknown[] = [];

    await command(() => {
      add('a');
      unit.afterCommit(async () => {
        const rows = await committed();
        log.push(['first', rows]);
      });
      unit.afterCommit(async () => void log.push('second'));
    });

    expect(log).toStrictEqual([['first', ['a:a']], 'second']);
  });

  it('should run the actions outside the transaction', async () => {
    const { command, unit, em, add } = await start();
    let inTransaction: boolean | undefined;

    await command(() => {
      add('a');
      unit.afterCommit(async () => {
        inTransaction = em.isInTransaction();
        await unit.run(() => add('b'));
      });
    });

    expect(inTransaction).toBe(false);
    expect(await committed()).toStrictEqual(['a:a', 'b:b']);
  });

  it('should let an action start a run inside em.transactional', async () => {
    const { em, unit, insert } = await start();

    await em.transactional(() =>
      unit.run(async () => {
        await insert('a');
        unit.afterCommit(() => unit.run(() => insert('b')));
      }),
    );

    expect(await committed()).toStrictEqual(['a:a', 'b:b']);
  });

  it('should drop the actions of a failed run', async () => {
    const { command, unit } = await start();
    const log: string[] = [];

    await expect(
      command(() => {
        unit.afterCommit(async () => void log.push('action'));
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(log).toStrictEqual([]);
  });

  it('should keep those of a nested run that succeeds and drop those of one that fails', async () => {
    const { command, unit } = await start();
    const log: string[] = [];
    const action = (name: string) => unit.afterCommit(async () => void log.push(name));

    await command(async () => {
      action('outer');
      await unit.run(() => action('inner'));
      await unit
        .run(() => {
          action('failed');
          throw new Error('inner failed');
        })
        .catch(() => {});
      action('last');
      expect(log).toStrictEqual([]);
    });

    expect(log).toStrictEqual(['outer', 'inner', 'last']);
  });

  it.each([1, 2])('should run every action, keep the commit and reject when %i fail', async (failing) => {
    const { command, unit, add } = await start();
    const errors = [new Error('one'), new Error('two')].slice(0, failing);
    const log: string[] = [];

    const result = command(() => {
      add('a');
      for (const error of errors) unit.afterCommit(() => Promise.reject(error));
      unit.afterCommit(async () => void log.push('last'));
    });

    if (failing === 1) await expect(result).rejects.toBe(errors[0]);
    else await expect(result).rejects.toMatchObject({ constructor: AggregateError, errors });
    expect(log).toStrictEqual(['last']);
    expect(await committed()).toStrictEqual(['a:a']);
  });

  it('should throw outside a run and after it settled', async () => {
    const { command, unit } = await start();
    const gate = deferred();
    let late: Promise<unknown> = Promise.resolve();
    const register = () => unit.afterCommit(async () => {});

    expect(register).toThrow(UnitOfWorkNotActiveException);
    await command(() => {
      late = gate.promise.then(register);
    });
    gate.resolve();

    await expect(late).rejects.toThrow(UnitOfWorkNotActiveException);
  });
});

describe('ENTITY_MANAGER_MIDDLEWARE', () => {
  it('should give each query and event outside HTTP its own EntityManager', async () => {
    const { command, insert, queries, events, em } = await start();
    await command(() => insert('a'));
    const load = () => em.findOneOrFail(Item, 'a');
    let handled: unknown;

    const first = await queries.ask(new Ask(load));
    const second = await queries.ask(new Ask(load));
    await events.publish([happened(async () => void (handled = await load()))]);

    expect(first).toMatchObject({ name: 'a' });
    expect(handled).toMatchObject({ name: 'a' });
    expect(new Set([first, second, handled]).size).toBe(3);
  });

  it('should be needed: without it the injected EntityManager is the global one, which MikroORM rejects', async () => {
    const { queries, events, em } = await start(false);
    const load = async () => void (await em.find(Item, {}));

    await expect(queries.ask(new Ask(load))).rejects.toThrow(/global EntityManager/);
    await expect(events.publish([happened(load)])).rejects.toThrow(/global EntityManager/);
  });

  it('should leave the transaction of a command in charge', async () => {
    const { command, queries, em, add } = await start();

    await command(async () => {
      add('a');
      await queries.ask(
        new Ask(async () => {
          expect(em.isInTransaction()).toBe(true);
          await em.flush();
          expect(await em.count(Item)).toBe(1);
        }),
      );
    });

    expect(await committed()).toStrictEqual(['a:a']);
  });
});

@Controller()
class ItemController {
  constructor(
    @Inject(EntityManager) private readonly em: EntityManager,
    @Inject(COMMAND_BUS) private readonly commands: ICommandBus,
  ) {}

  @Get('rename')
  async rename() {
    // Loaded by the request before the commands run, as a guard would.
    const before = await this.em.findOneOrFail(Item, 'a');
    const rename = async (name: string) => void ((await this.em.findOneOrFail(Item, 'a')).name = name);

    await this.commands
      .dispatch(
        new Work(async () => {
          await rename('rolled back');
          throw new Error('failed');
        }),
      )
      .catch(() => {});
    await this.commands.dispatch(
      new Work(() => {
        this.em.persist(this.em.create(Item, { id: 'b', name: currentExecutionContext()?.correlationId ?? '' }));
      }),
    );
    await this.em.flush();
    const afterFailure = before.name;
    await this.commands.dispatch(new Work(() => rename('committed')));
    return { afterFailure, afterSuccess: before.name };
  }
}

it('should run commands inside an HTTP request with ContextModule and the RequestContext of @mikro-orm/nestjs', async () => {
  @Module({ imports: [ContextModule, ...imports()], controllers: [ItemController], providers: [WorkHandler] })
  class AppModule {}
  const app = await NestFactory.create(AppModule, new ExpressAdapter(), { logger: false });
  apps.push(app);
  await app.listen(0);
  await observer.em.fork().insert(Item, { id: 'a', name: 'a' });

  const response = await fetch(`${await app.getUrl()}/rename`, { headers: { 'x-correlation-id': 'c-1' } });

  expect(await response.json()).toStrictEqual({ afterFailure: 'a', afterSuccess: 'committed' });
  expect(response.status).toBe(200);
  expect(await committed()).toStrictEqual(['a:committed', 'b:c-1']);
});

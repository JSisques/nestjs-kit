import 'reflect-metadata';

import {
  Command,
  currentExecutionContext,
  Query,
  type IBusMiddleware,
  type ICommandBus,
  type ICommandHandler,
  type IEventBus,
  type IEventHandler,
  type ILogger,
  type IMetrics,
  type IQueryBus,
  type IQueryHandler,
} from '@jsisques/ddd-kit/application';
import { DomainEvent, generateEventMetadata } from '@jsisques/ddd-kit/domain';
import { HandlerAlreadyRegisteredException } from '@jsisques/ddd-kit/infrastructure';
import { Controller, Get, Inject, Injectable, Module, Scope, type ModuleMetadata } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContextModule } from '../context/index.js';
import { LOGGER as LOGGING_LOGGER } from '../logging/index.js';
import {
  COMMAND_BUS,
  CommandHandler,
  CqrsModule,
  EVENT_BUS,
  EventHandler,
  LOGGER,
  METRICS,
  QUERY_BUS,
  QueryHandler,
  type ICqrsOptions,
} from './index.js';

const journal: string[] = [];
const apps: TestingModule[] = [];

beforeEach(() => {
  journal.length = 0;
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  vi.restoreAllMocks();
});

const start = async (metadata: ModuleMetadata, options?: ICqrsOptions) => {
  const app = await Test.createTestingModule({
    ...metadata,
    imports: [CqrsModule.forRoot(options), ...(metadata.imports ?? [])],
  }).compile();
  apps.push(app);
  await app.init();
  return {
    app,
    commands: app.get<ICommandBus>(COMMAND_BUS),
    queries: app.get<IQueryBus>(QUERY_BUS),
    events: app.get<IEventBus>(EVENT_BUS),
  };
};

class CreateOrder extends Command<string> {
  constructor(readonly orderId: string) {
    super();
  }
}

class GetOrder extends Query<number> {
  constructor(readonly number: number) {
    super();
  }
}

abstract class OrderEvent extends DomainEvent<undefined> {}

class OrderCreated extends OrderEvent {
  static readonly EVENT_NAME = 'order.created';
  readonly created = true;
}

class OrderPaid extends OrderEvent {
  static readonly EVENT_NAME = 'order.paid';
  readonly paid = true;
}

const orderEvent = (Event: typeof OrderCreated | typeof OrderPaid) =>
  new Event(generateEventMetadata({ occurredAt: new Date(), aggregateId: 'o-1', aggregateType: 'Order', aggregateVersion: 1 }), undefined);

@Injectable()
class Repository {
  readonly name = 'repo';
}

@CommandHandler(CreateOrder)
class CreateOrderHandler implements ICommandHandler<CreateOrder> {
  constructor(private readonly repository: Repository) {}

  readonly execute = async ({ orderId }: CreateOrder) => {
    journal.push('create');
    return `${this.repository.name}:${orderId}`;
  };
}

@QueryHandler(GetOrder)
class GetOrderHandler implements IQueryHandler<GetOrder> {
  constructor(private readonly repository: Repository) {}

  readonly execute = async ({ number }: GetOrder) => {
    journal.push('get');
    return number + this.repository.name.length;
  };
}

@EventHandler(OrderCreated, OrderPaid)
class AuditHandler implements IEventHandler<OrderCreated | OrderPaid> {
  constructor(private readonly repository: Repository) {}

  readonly handle = async (event: OrderCreated | OrderPaid) => {
    journal.push(`audit ${event.constructor.name} ${this.repository.name}`);
  };
}

@EventHandler(OrderCreated)
class NotifyHandler implements IEventHandler<OrderCreated> {
  readonly handle = async () => {
    journal.push('notify');
  };
}

@Module({ providers: [Repository, CreateOrderHandler, GetOrderHandler, AuditHandler, NotifyHandler] })
class OrdersModule {}

const exercise = async ({ commands, queries, events }: Awaited<ReturnType<typeof start>>) => {
  await commands.dispatch(new CreateOrder('o-1'));
  await queries.ask(new GetOrder(1));
  await events.publish([orderEvent(OrderCreated)]);
};

describe('CqrsModule handlers', () => {
  it('should register the handlers of feature modules, with their dependencies', async () => {
    const { commands, queries, events } = await start({ imports: [OrdersModule] }, { observability: false });

    await expect(commands.dispatch(new CreateOrder('o-1'))).resolves.toBe('repo:o-1');
    await expect(queries.ask(new GetOrder(1))).resolves.toBe(5);
    journal.length = 0;
    await events.publish([orderEvent(OrderCreated), orderEvent(OrderPaid)]);

    expect([...journal].sort()).toStrictEqual(['audit OrderCreated repo', 'audit OrderPaid repo', 'notify']);
    expect(journal.at(-1)).toBe('audit OrderPaid repo');
  });

  it('should have the handlers ready in onApplicationBootstrap', async () => {
    let result: string | undefined;

    @Injectable()
    class Seeder {
      constructor(@Inject(COMMAND_BUS) private readonly commands: ICommandBus) {}

      async onApplicationBootstrap() {
        result = await this.commands.dispatch(new CreateOrder('seed'));
      }
    }

    await start({ imports: [OrdersModule], providers: [Seeder] }, { observability: false });

    expect(result).toBe('repo:seed');
  });

  it('should register one instance once, even behind an alias', async () => {
    const { commands, events } = await start(
      {
        providers: [
          Repository,
          CreateOrderHandler,
          NotifyHandler,
          { provide: 'CREATE', useExisting: CreateOrderHandler },
          { provide: 'NOTIFY', useExisting: NotifyHandler },
          { provide: 'NOTIFY_AGAIN', inject: [NotifyHandler], useFactory: (handler: NotifyHandler) => handler },
        ],
      },
      { observability: false },
    );

    await events.publish([orderEvent(OrderCreated)]);

    expect(journal).toStrictEqual(['notify']);
    await expect(commands.dispatch(new CreateOrder('o-2'))).resolves.toBe('repo:o-2');
  });

  it('should stop the start with two handlers for one command', async () => {
    @CommandHandler(CreateOrder)
    class Second implements ICommandHandler<CreateOrder> {
      readonly execute = async () => 'second';
    }

    const started = start({ providers: [Repository, CreateOrderHandler, Second] });

    await expect(started).rejects.toThrow(HandlerAlreadyRegisteredException);
    await expect(start({ providers: [Repository, CreateOrderHandler, Second] })).rejects.toThrow('CreateOrder');
  });

  it('should stop the start with two handlers for one query', async () => {
    @QueryHandler(GetOrder)
    class Second implements IQueryHandler<GetOrder> {
      readonly execute = async () => 0;
    }

    await expect(start({ providers: [Repository, GetOrderHandler, Second] })).rejects.toThrow(HandlerAlreadyRegisteredException);
  });

  it('should reject a request-scoped handler', async () => {
    @Injectable({ scope: Scope.REQUEST })
    @CommandHandler(CreateOrder)
    class PerRequest implements ICommandHandler<CreateOrder> {
      readonly execute = async () => 'x';
    }

    await expect(start({ providers: [PerRequest] })).rejects.toThrow('PerRequest cannot be a handler: it is request-scoped');
  });

  it('should reject a handler that is request-scoped through a dependency', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class Tenant {}

    @QueryHandler(GetOrder)
    class ByTenant implements IQueryHandler<GetOrder> {
      constructor(readonly tenant: Tenant) {}

      readonly execute = async () => 0;
    }

    await expect(start({ providers: [Tenant, ByTenant] })).rejects.toThrow('ByTenant cannot be a handler: it is request-scoped');
  });

  it('should reject a transient handler', async () => {
    @Injectable({ scope: Scope.TRANSIENT })
    @EventHandler(OrderCreated)
    class Fleeting implements IEventHandler<OrderCreated> {
      readonly handle = async () => {};
    }

    await expect(start({ providers: [Fleeting] })).rejects.toThrow('Fleeting cannot be a handler: it is transient');
  });

  it('should only accept, at compile time, a class that handles the message', () => {
    class Unrelated {}
    class OnlyCreated {
      readonly handle = async (event: OrderCreated) => void journal.push(String(event.created));
    }

    // Never called: decorating a shared handler would mark it for the other tests.
    const rejected = () => {
      // @ts-expect-error not a command handler
      CommandHandler(CreateOrder)(Unrelated);
      // @ts-expect-error a query handler is not a command handler of this command
      CommandHandler(CreateOrder)(GetOrderHandler);
      // @ts-expect-error not a handler of this query
      QueryHandler(GetOrder)(CreateOrderHandler);
      // @ts-expect-error a query is not a command
      CommandHandler(GetOrder);
      // @ts-expect-error it does not handle OrderPaid
      EventHandler(OrderCreated, OrderPaid)(OnlyCreated);
    };

    expect(rejected).toBeTypeOf('function');
    expect(LOGGER).toBe(LOGGING_LOGGER);
  });
});

const tracing = (name: string): IBusMiddleware => ({
  handle: async (_message, next) => {
    journal.push(`${name} in`);
    try {
      return await next();
    } finally {
      journal.push(`${name} out`);
    }
  },
});

const loggerInto = (entries: unknown[][]): ILogger => ({ log: (...entry) => void entries.push(entry) });

describe('CqrsModule middlewares and observability', () => {
  it('should run the middlewares of each bus in the given order, inside observability', async () => {
    const logger: ILogger = { log: (_level, message) => void journal.push(`log ${message}`) };
    const buses = await start(
      {
        imports: [OrdersModule],
        providers: [
          { provide: LOGGER, useValue: logger },
          ...['c1', 'c2', 'q1', 'q2', 'e1', 'e2'].map((name) => ({ provide: name, useValue: tracing(name) })),
        ],
      },
      { commandMiddlewares: ['c2', 'c1'], queryMiddlewares: ['q1', 'q2'], eventMiddlewares: ['e2', 'e1'] },
    );

    await buses.commands.dispatch(new CreateOrder('o-1'));
    expect(journal).toStrictEqual(['c2 in', 'c1 in', 'create', 'c1 out', 'c2 out', 'log CreateOrder success']);

    journal.length = 0;
    await buses.queries.ask(new GetOrder(1));
    expect(journal).toStrictEqual(['q1 in', 'q2 in', 'get', 'q2 out', 'q1 out', 'log GetOrder success']);

    journal.length = 0;
    await buses.events.publish([orderEvent(OrderPaid), orderEvent(OrderPaid)]);
    expect(journal).toStrictEqual([
      'e2 in',
      'e1 in',
      'audit OrderPaid repo',
      'audit OrderPaid repo',
      'e1 out',
      'e2 out',
      'log order.paid,order.paid success',
    ]);
  });

  it('should use the LOGGER and METRICS of a module that is not global', async () => {
    const entries: unknown[][] = [];
    const records: unknown[][] = [];
    const metrics: IMetrics = {
      increment: (name, tags) => void records.push([name, tags]),
      observe: (name, _value, tags) => void records.push([name, tags]),
    };

    @Module({
      providers: [
        { provide: LOGGER, useValue: loggerInto(entries) },
        { provide: METRICS, useValue: metrics },
      ],
    })
    class ObservabilityModule {}

    const { commands } = await start({ imports: [OrdersModule, ObservabilityModule] });
    await commands.dispatch(new CreateOrder('o-1'));

    expect(entries).toStrictEqual([['info', 'CreateOrder success', expect.objectContaining({ message: 'CreateOrder' })]]);
    expect(records).toStrictEqual([
      ['bus.message', { message: 'CreateOrder', outcome: 'success' }],
      ['bus.message.duration', { message: 'CreateOrder', outcome: 'success' }],
    ]);
  });

  it('should write with the console logger and record no metrics when the application provides neither', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await exercise(await start({ imports: [OrdersModule] }));
    const { commands } = await start({});
    await expect(commands.dispatch(new CreateOrder('o-1'))).rejects.toThrow('CreateOrder');

    expect(log.mock.calls.map(([line]) => String(line).split(' {')[0])).toStrictEqual([
      'info CreateOrder success',
      'info GetOrder success',
      'info order.created success',
    ]);
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('error CreateOrder error'));
  });

  it('should neither log nor measure with observability off', async () => {
    const entries: unknown[][] = [];
    const increment = vi.fn();
    const observe = vi.fn();
    const log = vi.spyOn(console, 'log');

    await exercise(
      await start(
        {
          imports: [OrdersModule],
          providers: [
            { provide: LOGGER, useValue: loggerInto(entries) },
            { provide: METRICS, useValue: { increment, observe } },
          ],
        },
        { observability: false },
      ),
    );

    expect(entries).toStrictEqual([]);
    expect(increment).not.toHaveBeenCalled();
    expect(observe).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });
});

const seen: (string | undefined)[] = [];

@CommandHandler(CreateOrder)
class ContextHandler implements ICommandHandler<CreateOrder> {
  readonly execute = async () => {
    seen.push(currentExecutionContext()?.correlationId);
    return 'ok';
  };
}

@Controller()
class OrdersController {
  constructor(@Inject(COMMAND_BUS) private readonly commands: ICommandBus) {}

  @Get('orders')
  create() {
    return this.commands.dispatch(new CreateOrder('o-1'));
  }
}

const requestEntries: unknown[][] = [];

@Module({
  imports: [ContextModule, CqrsModule.forRoot()],
  controllers: [OrdersController],
  providers: [ContextHandler, { provide: LOGGER, useValue: loggerInto(requestEntries) }],
})
class HttpModule {}

describe('CqrsModule in an HTTP application', () => {
  it('should give a dispatch the correlation id of the request', async () => {
    const app = await NestFactory.create(HttpModule, new ExpressAdapter(), { logger: false });
    await app.listen(0, '127.0.0.1');

    await fetch(`${await app.getUrl()}/orders`, { headers: { 'x-correlation-id': 'req-1' } });
    await app.close();

    expect(seen).toStrictEqual(['req-1']);
    expect(requestEntries).toStrictEqual([['info', 'CreateOrder success', expect.objectContaining({ correlationId: 'req-1' })]]);
  });
});

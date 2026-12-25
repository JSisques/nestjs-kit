import 'reflect-metadata';

import {
  Command,
  currentExecutionContext,
  type ICommandBus,
  type ICommandHandler,
  type IEventBus,
  type IEventHandler,
} from '@jsisques/ddd-kit/application';
import {
  AggregateRoot,
  Criteria,
  DomainEvent,
  FilterFieldRegistry,
  generateEventMetadata,
  StringValueObject,
  VersionConflictException,
  type IFilter,
  type ISort,
} from '@jsisques/ddd-kit/domain';
import { InMemoryReadRepository, type IPersistenceMapper } from '@jsisques/ddd-kit/infrastructure';
import { parseCriteria } from '@jsisques/ddd-kit/transport';
import { Inject, Injectable } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { DataSource, EntitySchema, type DataSourceOptions } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { COMMAND_BUS, CommandHandler, CqrsModule, EVENT_BUS, EventHandler } from '../cqrs/index.js';
import {
  TypeOrmPersistenceModule,
  TypeOrmReadRepository,
  TypeOrmUnitOfWork,
  TypeOrmWriteRepository,
  UNIT_OF_WORK,
  UNIT_OF_WORK_MIDDLEWARE,
} from './index.js';

class OrderId extends StringValueObject {}

interface IAddress {
  city: string;
  zip?: string | null;
}

interface ILine {
  id: string;
  product: string;
  deliverTo?: IAddress | null;
  order?: IOrderModel;
}

class OrderChanged extends DomainEvent {
  static readonly EVENT_NAME = 'order.changed';

  constructor(
    orderId: string,
    readonly change: string,
  ) {
    super(generateEventMetadata({ occurredAt: new Date(), aggregateId: orderId, aggregateType: 'Order', aggregateVersion: 1 }));
  }
}

class Order extends AggregateRoot<OrderId> {
  constructor(
    id: string,
    public code: string,
    public lines: ILine[] = [],
    public address?: IAddress | null,
    public note?: string | null,
    public extra?: Record<string, unknown> | null,
  ) {
    super(new OrderId(id));
  }

  change(code: string, lines = this.lines): this {
    this.code = code;
    this.lines = lines;
    this.record(new OrderChanged(this.id.toPrimitives(), code));
    return this;
  }
}

interface IOrderModel {
  id: string;
  code: string;
  version: number;
  lines: ILine[];
  address?: IAddress | null;
  note?: string | null;
  extra?: Record<string, unknown> | null;
}

const address = {
  columns: {
    city: { type: 'text', nullable: true },
    zip: { type: 'text', nullable: true },
  },
} as const;
const AddressSchema = new EntitySchema<IAddress>({ name: 'Address', ...address });

const OrderLineEntity = new EntitySchema<ILine>({
  name: 'OrderLine',
  columns: { id: { type: 'text', primary: true }, product: { type: 'text' } },
  embeddeds: { deliverTo: { schema: AddressSchema, prefix: 'deliver_to_' } },
  relations: {
    order: { type: 'many-to-one', target: 'Order', inverseSide: 'lines', nullable: false },
  },
});

const OrderEntity = new EntitySchema<IOrderModel>({
  name: 'Order',
  tableName: 'orders',
  columns: {
    id: { type: 'text', primary: true },
    code: { type: 'text', unique: true },
    version: { type: 'integer' },
    note: { type: 'text', nullable: true },
    extra: { type: 'jsonb', nullable: true },
  },
  embeddeds: { address: { schema: AddressSchema, prefix: 'address_' } },
  relations: { lines: { type: 'one-to-many', target: 'OrderLine', inverseSide: 'order' } },
});

interface IPlant {
  id: number;
  name: string | null;
  height: number | null;
  edible: boolean;
  plantedAt: Date | null;
  origin: { country: string; rank?: number | null } | null;
}

const PlantEntity = new EntitySchema<IPlant>({
  name: 'Plant',
  columns: {
    id: { type: 'integer', primary: true },
    name: { type: 'text', nullable: true },
    height: { type: 'double precision', nullable: true },
    edible: { type: 'boolean' },
    plantedAt: { type: 'timestamptz', nullable: true, name: 'planted_at' },
    origin: { type: 'json', nullable: true },
  },
});

interface ISeed {
  code: string;
  label: string;
  version: number;
}

// Another schema, a primary key with another name, and column names that are not those of the properties.
const SeedEntity = new EntitySchema<ISeed>({
  name: 'Seed',
  tableName: 'seeds',
  schema: 'garden',
  columns: {
    code: { type: 'text', primary: true, name: 'seed_code' },
    label: { type: 'text', name: 'seed label' },
    version: { type: 'integer', name: 'row_version' },
  },
});

const PairEntity = new EntitySchema<{ a: string; b: string; version: number }>({
  name: 'Pair',
  columns: { a: { type: 'text', primary: true }, b: { type: 'text', primary: true }, version: { type: 'integer' } },
});

// Three levels, a child of each kind of relation, and a composite key that includes the parent.
interface IDelivery {
  city?: string | null;
  plant?: { id: number } | null;
}

interface IBoxModel {
  id: string;
  version: number;
  trays?: { no: number; label: string; parts?: { id: string; name?: string }[] }[];
  seal?: { id: string } | null;
  delivery?: IDelivery | null;
}

const DeliverySchema = new EntitySchema<IDelivery>({
  name: 'Delivery',
  columns: { city: { type: 'text', nullable: true } },
  relations: { plant: { type: 'many-to-one', target: 'Plant', nullable: true } },
});

const BoxEntity = new EntitySchema<IBoxModel>({
  name: 'Box',
  columns: { id: { type: 'text', primary: true }, version: { type: 'integer' } },
  embeddeds: { delivery: { schema: DeliverySchema, prefix: 'delivery_' } },
  relations: {
    trays: { type: 'one-to-many', target: 'Tray', inverseSide: 'box' },
    seal: { type: 'one-to-one', target: 'Seal', inverseSide: 'box' },
  },
});
const TrayEntity = new EntitySchema<{ boxId: string; no: number; label: string; box: unknown; parts: unknown[] }>({
  name: 'Tray',
  columns: { boxId: { type: 'text', primary: true }, no: { type: 'integer', primary: true }, label: { type: 'text' } },
  relations: {
    box: { type: 'many-to-one', target: 'Box', inverseSide: 'trays', joinColumn: { name: 'boxId' }, cascade: true, onDelete: 'CASCADE' },
    parts: { type: 'one-to-many', target: 'Part', inverseSide: 'tray' },
  },
});
const PartEntity = new EntitySchema<{ id: string; name: string | null; tray: unknown }>({
  name: 'Part',
  columns: { id: { type: 'text', primary: true }, name: { type: 'text', nullable: true } },
  relations: { tray: { type: 'many-to-one', target: 'Tray', inverseSide: 'parts', nullable: false } },
});
class Seal {
  box?: unknown;
  constructor(readonly id: string) {}
}
class WaxSeal extends Seal {}
const SealEntity = new EntitySchema<Seal>({
  name: 'Seal',
  target: Seal,
  inheritance: { pattern: 'STI', column: { name: 'kind', type: 'text' } },
  columns: { id: { type: 'text', primary: true } },
  relations: { box: { type: 'one-to-one', target: 'Box', inverseSide: 'seal', joinColumn: true, nullable: false } },
});

const WaxSealEntity = new EntitySchema<WaxSeal>({ name: 'WaxSeal', target: WaxSeal, type: 'entity-child', columns: {} });

const orderMapper: IPersistenceMapper<Order, IOrderModel> = {
  toDomain: ({ id, code, lines }) =>
    new Order(
      id,
      code,
      lines.map((line) => ({ id: line.id, product: line.product })).sort((a, b) => a.id.localeCompare(b.id)),
    ),
  // What the aggregate does not have is left out.
  toPersistence: ({ id, code, lines, address, note, extra, version }) => ({
    id: id.toPrimitives(),
    code,
    lines,
    version,
    ...(address !== undefined && { address }),
    ...(note !== undefined && { note }),
    ...(extra !== undefined && { extra }),
  }),
};

@Injectable()
class OrderRepository extends TypeOrmWriteRepository<OrderId, Order, IOrderModel> {
  constructor(@Inject(UNIT_OF_WORK) unitOfWork: TypeOrmUnitOfWork, @Inject(EVENT_BUS) eventBus: IEventBus) {
    super({ unitOfWork, eventBus, entity: OrderEntity, mapper: orderMapper, relations: ['lines'] });
  }
}

class Seed extends AggregateRoot<OrderId> {
  constructor(
    code: string,
    public label: string,
  ) {
    super(new OrderId(code));
  }
}

@Injectable()
class SeedRepository extends TypeOrmWriteRepository<OrderId, Seed, ISeed> {
  constructor(@Inject(UNIT_OF_WORK) unitOfWork: TypeOrmUnitOfWork, @Inject(EVENT_BUS) eventBus: IEventBus) {
    super({
      unitOfWork,
      eventBus,
      entity: SeedEntity,
      mapper: {
        toDomain: ({ code, label }) => new Seed(code, label),
        toPersistence: ({ id, label, version }) => ({ code: id.toPrimitives(), label, version }),
      },
    });
  }
}

class Box extends AggregateRoot<OrderId> {
  constructor(
    boxId: string,
    public trays?: IBoxModel['trays'],
    public seal?: IBoxModel['seal'],
    public delivery?: IBoxModel['delivery'],
  ) {
    super(new OrderId(boxId));
  }
}

@Injectable()
class BoxRepository extends TypeOrmWriteRepository<OrderId, Box, IBoxModel> {
  constructor(@Inject(UNIT_OF_WORK) unitOfWork: TypeOrmUnitOfWork, @Inject(EVENT_BUS) eventBus: IEventBus) {
    super({
      unitOfWork,
      eventBus,
      entity: BoxEntity,
      mapper: {
        toDomain: ({ id, trays, seal }) => new Box(id, trays, seal),
        toPersistence: ({ id, trays, seal, delivery, version }) => ({
          id: id.toPrimitives(),
          version,
          ...(trays !== undefined && { trays }),
          ...(seal !== undefined && { seal }),
          ...(delivery !== undefined && { delivery }),
        }),
      },
      relations: ['trays', 'trays.parts', 'seal'],
    });
  }
}

@Injectable()
class PlantRepository extends TypeOrmReadRepository<number, IPlant, IPlant> {
  constructor(@Inject(UNIT_OF_WORK) unitOfWork: TypeOrmUnitOfWork) {
    super({ unitOfWork, entity: PlantEntity, toView: (row) => ({ ...row }) });
  }
}

class Work extends Command<unknown> {
  constructor(readonly work: () => unknown) {
    super();
  }
}

@CommandHandler(Work)
class WorkHandler implements ICommandHandler<Work> {
  readonly execute = async (command: Work) => command.work();
}

// What each published event finds: its change, the code already committed, and its correlation ids.
interface IPublished {
  change: string;
  stored: string | undefined;
  correlationId: string;
  handledCorrelationId: string | undefined;
  causationId: string | null;
}
const published: IPublished[] = [];
let failPublish = false;

@EventHandler(OrderChanged)
class OrderChangedHandler implements IEventHandler<OrderChanged> {
  readonly handle = async (event: OrderChanged) => {
    if (failPublish) throw new Error('publish failed');
    const stored = await observer.manager.findOneBy(OrderEntity, { id: event.aggregateId });
    published.push({
      change: event.change,
      stored: stored?.code,
      correlationId: event.correlationId,
      handledCorrelationId: currentExecutionContext()?.correlationId,
      causationId: event.causationId,
    });
  };
}

let container: StartedPostgreSqlContainer;
// A second DataSource, with its own connections: it only sees what is committed.
let observer: DataSource;
const apps: { close(): Promise<void> }[] = [];

const options = (): DataSourceOptions => ({
  type: 'postgres',
  url: container.getConnectionUri(),
  entities: [OrderEntity, OrderLineEntity, PlantEntity, SeedEntity, PairEntity, BoxEntity, TrayEntity, PartEntity, SealEntity, WaxSealEntity],
});

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18-alpine').start();
  observer = await new DataSource(options()).initialize();
  await observer.query('create schema garden');
  await observer.synchronize();
}, 300_000);

afterAll(async () => {
  await observer?.destroy();
  await container?.stop();
});

beforeEach(async () => {
  published.length = 0;
  failPublish = false;
  await observer.query('truncate order_line, orders, plant, garden.seeds, box, tray, part, seal');
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const start = async (poolSize?: number) => {
  const app = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({ ...options(), ...(poolSize !== undefined && { poolSize }) } as DataSourceOptions),
      TypeOrmPersistenceModule.forRoot(),
      CqrsModule.forRoot({ observability: false, commandMiddlewares: [UNIT_OF_WORK_MIDDLEWARE] }),
    ],
    providers: [OrderRepository, SeedRepository, BoxRepository, PlantRepository, WorkHandler, OrderChangedHandler],
  }).compile();
  apps.push(app);
  await app.init();
  const commands = app.get<ICommandBus>(COMMAND_BUS);
  return {
    unit: app.get<TypeOrmUnitOfWork>(UNIT_OF_WORK),
    dataSource: app.get(DataSource),
    orders: app.get(OrderRepository),
    seeds: app.get(SeedRepository),
    boxes: app.get(BoxRepository),
    plants: app.get(PlantRepository),
    command: (work: () => unknown) => commands.dispatch(new Work(work)),
  };
};

const id = (value: string) => new OrderId(value);

const load = async (orders: OrderRepository, value: string): Promise<Order> => {
  const order = await orders.findById(id(value));
  if (order === null) throw new Error(`No order ${value}`);
  return order;
};

const stored = async (orderId: string) => {
  const order = await observer.manager.findOneOrFail(OrderEntity, { where: { id: orderId }, relations: { lines: true } });
  order.lines.sort((a, b) => a.id.localeCompare(b.id));
  return order;
};

const committed = async () =>
  (await observer.manager.find(OrderEntity, { order: { id: 'ASC' }, relations: { lines: true } })).map(
    ({ id: orderId, code, version, lines }) =>
      `${orderId}:${code}@${version}[${lines
        .map((line) => `${line.id}=${line.product}`)
        .sort()
        .join()}]`,
  );

const deferred = () => {
  let resolve = (): void => {};
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

describe('TypeOrmWriteRepository', () => {
  it('should store a new aggregate with its children at version 1, and find it again', async () => {
    const { orders } = await start();
    const lines = [{ id: 'l-1', product: 'fern' }];
    const order = new Order('o-1', 'A', lines);

    await orders.save(order);

    expect(order.version).toBe(1);
    expect(order.lines).toStrictEqual([{ id: 'l-1', product: 'fern' }]);
    expect(await committed()).toStrictEqual(['o-1:A@1[l-1=fern]']);
    const found = await load(orders, 'o-1');
    expect(found).toMatchObject({ code: 'A', version: 1, lines: [{ id: 'l-1', product: 'fern' }] });
    expect(await orders.findById(id('missing'))).toBeNull();
  });

  it('should add, change and remove children, and raise the version when only they change', async () => {
    const { orders } = await start();
    const order = new Order('o-1', 'A', [
      { id: 'l-1', product: 'fern' },
      { id: 'l-2', product: 'moss' },
    ]);
    await orders.save(order);

    order.lines = [
      { id: 'l-2', product: 'ivy' },
      { id: 'l-3', product: 'palm' },
    ];
    await orders.save(order);

    expect(order.version).toBe(2);
    expect(await committed()).toStrictEqual(['o-1:A@2[l-2=ivy,l-3=palm]']);
    expect(await observer.manager.count(OrderLineEntity)).toBe(2);
  });

  it('should store a change inside a JSON property alone', async () => {
    const { orders } = await start();
    const order = new Order('o-1', 'A', [], undefined, undefined, { tags: ['a'] });
    await orders.save(order);

    order.extra = { tags: ['b'] };
    await orders.save(order);

    expect((await stored('o-1')).extra).toStrictEqual({ tags: ['b'] });
  });

  it('should keep what the mapper leaves out, and clear what it gives as null', async () => {
    const { orders } = await start();
    const order = new Order('o-1', 'A', [], { city: 'Madrid' }, 'kept', { a: 1 });
    await orders.save(order);

    order.address = order.note = order.extra = undefined;
    await orders.save(order.change('B'));
    expect(await stored('o-1')).toMatchObject({ note: 'kept', address: { city: 'Madrid' }, extra: { a: 1 } });

    order.address = order.note = order.extra = null;
    await orders.save(order);
    expect(await stored('o-1')).toMatchObject({ note: null, address: { city: null, zip: null }, extra: null });
  });

  it('should replace a value object, not merge it, in the aggregate and in its children', async () => {
    const { orders } = await start();
    const full = { city: 'Madrid', zip: '28001' };
    const order = new Order('o-1', 'A', [{ id: 'l-1', product: 'fern', deliverTo: full }], full);
    await orders.save(order);

    order.address = { city: 'Lugo' };
    order.lines = [{ id: 'l-1', product: 'fern', deliverTo: { city: 'Vigo' } }];
    await orders.save(order);

    const row = await stored('o-1');
    expect(row.address).toMatchObject({ city: 'Lugo', zip: null });
    expect(row.lines[0]?.deliverTo).toMatchObject({ city: 'Vigo', zip: null });
    expect(order.address).toStrictEqual({ city: 'Lugo' });
  });

  it('should reject a stale save, store and publish nothing, and keep the events', async () => {
    const { orders } = await start();
    await orders.save(new Order('o-1', 'A'));
    const stale = await load(orders, 'o-1');
    await orders.save((await load(orders, 'o-1')).change('B'));
    published.length = 0;
    stale.lines = [{ id: 'l-9', product: 'weed' }];

    const failure = await orders.save(stale.change('C')).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(VersionConflictException);
    expect(failure).toMatchObject({ storedVersion: 2, attemptedVersion: 1 });
    expect(stale.version).toBe(1);
    expect(stale.peekDomainEvents()).toHaveLength(1);
    expect(published).toStrictEqual([]);
    expect(await committed()).toStrictEqual(['o-1:B@2[]']);
  });

  it('should reject a new aggregate whose id is stored, and an old one that was deleted', async () => {
    const { orders } = await start();
    await orders.save(new Order('o-1', 'A'));
    const deleted = await load(orders, 'o-1');

    await expect(orders.save(new Order('o-1', 'B'))).rejects.toMatchObject({ storedVersion: 1, attemptedVersion: 0 });

    await orders.delete(await load(orders, 'o-1'));
    await expect(orders.save(deleted)).rejects.toMatchObject({ storedVersion: 0, attemptedVersion: 1 });
    expect(await committed()).toStrictEqual([]);
  });

  it('should not take another repeated key for a version conflict', async () => {
    const { orders } = await start();
    await orders.save(new Order('o-1', 'A'));

    await expect(orders.save(new Order('o-2', 'A'))).rejects.toMatchObject({ driverError: { code: '23505' } });
  });

  it.each(['save', 'delete'] as const)('should let only one of two concurrent commands change it, with %s', async (second) => {
    const { orders, command } = await start();
    await orders.save(new Order('o-1', 'A'));
    const loaded = [deferred(), deferred()] as const;

    const run = (own: 0 | 1, write: 'save' | 'delete') =>
      command(async () => {
        const order = await load(orders, 'o-1');
        loaded[own].resolve();
        await loaded[own === 0 ? 1 : 0].promise;
        await orders[write](order.change(`by ${own}`));
      });
    const results = await Promise.allSettled([run(0, 'save'), run(1, second)]);

    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(VersionConflictException);
    expect(published).toHaveLength(1);
  });

  it('should let only one of two concurrent commands create it', async () => {
    const { orders, command } = await start();
    const ready = [deferred(), deferred()] as const;

    const run = (own: 0 | 1) =>
      command(async () => {
        ready[own].resolve();
        await ready[own === 0 ? 1 : 0].promise;
        await orders.save(new Order('o-1', `${own}`));
      });
    const results = await Promise.allSettled([run(0), run(1)]);

    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ code: 'VERSION_CONFLICT', storedVersion: 1, attemptedVersion: 0 });
  });

  it('should need only one connection', async () => {
    const { orders, plants, command } = await start(1);
    await orders.save(new Order('o-1', 'A'));

    const create = (n: number) => command(() => orders.save(new Order('o-1', `${n}`)));
    const results = await Promise.allSettled(Array.from({ length: 5 }, (_, n) => create(n)));
    await command(async () => {
      await orders.save((await load(orders, 'o-1')).change('B'));
      await plants.findByCriteria(new Criteria({ pagination: { page: 1, pageSize: 1 } }));
    });

    for (const result of results) expect(result).toMatchObject({ status: 'rejected', reason: { code: 'VERSION_CONFLICT' } });
    expect(await committed()).toStrictEqual(['o-1:B@2[]']);
  }, 15_000);

  it('should let a command go on after a version conflict that it catches', async () => {
    const { orders, command } = await start();
    await orders.save(new Order('o-1', 'A'));
    const stale = await load(orders, 'o-1');
    await orders.save(await load(orders, 'o-1'));

    await command(async () => {
      await expect(orders.save(stale)).rejects.toBeInstanceOf(VersionConflictException);
      await expect(orders.save(new Order('o-1', 'C'))).rejects.toBeInstanceOf(VersionConflictException);
      await orders.save(new Order('o-2', 'B'));
    });

    expect(await committed()).toStrictEqual(['o-1:A@2[]', 'o-2:B@1[]']);
  });

  it('should publish after the commit, in the context of the command, and clear the events at save', async () => {
    const { orders, command } = await start();
    const order = new Order('o-1', 'A').change('B');
    let correlationId: string | undefined;

    await command(async () => {
      correlationId = currentExecutionContext()?.correlationId;
      await orders.save(order);
      expect(order.peekDomainEvents()).toStrictEqual([]);
      expect(published).toStrictEqual([]);
      await orders.save(order.change('C'));
      expect((await load(orders, 'o-1')).code).toBe('C');
    });

    const envelope = { stored: 'C', correlationId, handledCorrelationId: correlationId, causationId: expect.any(String) as string };
    expect(correlationId).toBeTypeOf('string');
    expect(published).toStrictEqual([
      { change: 'B', ...envelope },
      { change: 'C', ...envelope },
    ]);
  });

  it('should store and publish nothing when the command fails after the save', async () => {
    const { orders, command } = await start();

    await expect(
      command(async () => {
        await orders.save(new Order('o-1', 'A').change('B'));
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(published).toStrictEqual([]);
    expect(await committed()).toStrictEqual([]);
  });

  it('should keep the aggregate stored and its events when publishing fails outside a run', async () => {
    const { orders } = await start();
    const order = new Order('o-1', 'A').change('B');
    failPublish = true;

    await expect(orders.save(order)).rejects.toThrow('publish failed');
    expect(order).toMatchObject({ version: 1 });
    expect(order.peekDomainEvents()).toHaveLength(1);
    expect(await committed()).toStrictEqual(['o-1:B@1[]']);

    failPublish = false;
    await orders.save(order);
    expect(published.map(({ change }) => change)).toStrictEqual(['B']);
    expect(order.peekDomainEvents()).toStrictEqual([]);
  });

  it('should delete the aggregate with its children, publish its events and go back to version 0', async () => {
    const { orders } = await start();
    const order = new Order('o-1', 'A', [{ id: 'l-1', product: 'fern' }]);
    await orders.save(order);

    await orders.delete(order.change('gone'));

    expect(order.version).toBe(0);
    expect(published).toMatchObject([{ change: 'gone', stored: undefined }]);
    expect(await committed()).toStrictEqual([]);
    expect(await observer.manager.count(OrderLineEntity)).toBe(0);
  });

  it('should reject a stale delete, also of an aggregate that was never loaded', async () => {
    const { orders } = await start();
    await orders.save(new Order('o-1', 'A'));

    await expect(orders.delete(new Order('o-1', 'A'))).rejects.toMatchObject({ storedVersion: 1, attemptedVersion: 0 });
    await expect(orders.delete(new Order('o-2', 'A'))).resolves.toBeUndefined();

    expect(await committed()).toStrictEqual(['o-1:A@1[]']);
  });

  it('should save several aggregates at once in one command', async () => {
    const { orders, command } = await start();

    await command(() => Promise.all(['1', '2', '3'].map((n) => orders.save(new Order(`o-${n}`, n)))));

    expect(await committed()).toStrictEqual(['o-1:1@1[]', 'o-2:2@1[]', 'o-3:3@1[]']);
  });

  it('should honor the schema, the column names and a primary key with another name', async () => {
    const { seeds } = await start();
    const seed = new Seed('s-1', 'oak');
    await seeds.save(seed);
    seed.label = 'ash';
    await seeds.save(seed);

    expect(await observer.manager.find(SeedEntity)).toStrictEqual([{ code: 's-1', label: 'ash', version: 2 }]);
    expect(await seeds.findById(id('s-1'))).toMatchObject({ label: 'ash', version: 2 });
    await expect(seeds.save(new Seed('s-1', 'elm'))).rejects.toMatchObject({ storedVersion: 2, attemptedVersion: 0 });
    await seeds.delete(seed);
    expect(await observer.manager.find(SeedEntity)).toStrictEqual([]);
  });

  it('should reject an entity with a composite primary key', async () => {
    const { unit } = await start();
    const pairs = new TypeOrmReadRepository<string, object, object>({ unitOfWork: unit, entity: PairEntity, toView: (row) => row });

    await expect(pairs.findById('a')).rejects.toThrow('A repository needs an entity with a single primary key');
    await expect(pairs.findByCriteria(new Criteria())).rejects.toThrow('single primary key');
  });
});

describe('children of an aggregate', () => {
  // Such as `1[p-1=a] 2[]`, with the seal at the end.
  const box = async (boxId: string) => {
    const row = await observer.manager.findOneOrFail(BoxEntity, {
      where: { id: boxId },
      relations: { trays: { parts: true }, seal: true } as never,
    });
    const trays = (row.trays ?? [])
      .sort((a, b) => a.no - b.no)
      .map(({ no, parts = [] }) => `${no}[${parts.map((part) => `${part.id}=${part.name}`).sort().join()}]`);
    return [...trays, row.seal?.id].filter(Boolean).join(' ');
  };
  const tray = (no: number, ...parts: { id: string; name?: string }[]) => ({ no, label: 'tray', parts });
  const p1 = { id: 'p-1', name: 'a' };

  it('should move a grandchild between children, also from one that is removed', async () => {
    const { boxes } = await start();
    const aggregate = new Box('b-1', [tray(1, p1), tray(2)]);
    await boxes.save(aggregate);
    expect(await box('b-1')).toBe('1[p-1=a] 2[]');

    // Without its name, which keeps the stored one.
    aggregate.trays = [tray(1), tray(2, { id: 'p-1' })];
    await boxes.save(aggregate);
    expect(await box('b-1')).toBe('1[] 2[p-1=a]');

    aggregate.trays = [tray(3, { id: 'p-1' })];
    await boxes.save(aggregate);
    expect(await box('b-1')).toBe('3[p-1=a]');
  });

  it('should remove children with theirs, keep the ones left out, and delete everything', async () => {
    const { boxes } = await start();
    const aggregate = new Box('b-1', [tray(1, p1), tray(2, { id: 'p-2', name: 'b' })], { id: 's-1' });
    await boxes.save(aggregate);

    aggregate.trays = [{ no: 1, label: 'without its parts' }];
    aggregate.seal = undefined;
    await boxes.save(aggregate);
    expect(await box('b-1')).toBe('1[p-1=a] s-1');

    await boxes.delete(aggregate);
    for (const entity of ['Box', 'Tray', 'Part', 'Seal']) expect(await observer.manager.count(entity)).toBe(0);
  });

  it('should store a child of a subclass, and one that refers to its parent', async () => {
    const { boxes } = await start();
    const parent = tray(1);
    parent.parts.push({ ...p1, tray: parent } as typeof p1);

    await boxes.save(new Box('b-1', [parent], new WaxSeal('s-1')));

    expect(await box('b-1')).toBe('1[p-1=a] s-1');
    expect(await observer.manager.count(WaxSealEntity)).toBe(1);
    expect(parent.parts[0]).toHaveProperty('tray', parent);
  });

  it('should replace an embedded object with its reference to another aggregate', async () => {
    const { boxes } = await start();
    await observer.manager.insert(PlantEntity, { id: 1, edible: true });
    const aggregate = new Box('b-1', [], null, { city: 'Lugo', plant: { id: 1 } });
    await boxes.save(aggregate);
    const delivery = async () =>
      (await observer.manager.findOneOrFail(BoxEntity, { where: { id: 'b-1' }, relations: { delivery: { plant: true } } as never })).delivery;
    expect(await delivery()).toMatchObject({ city: 'Lugo', plant: { id: 1 } });

    aggregate.delivery = { city: 'Vigo' };
    await boxes.save(aggregate);

    expect(await delivery()).toMatchObject({ city: 'Vigo', plant: null });
  });

  it('should replace and clear a one-to-one child', async () => {
    const { boxes } = await start();
    const aggregate = new Box('b-1', [], { id: 's-1' });
    await boxes.save(aggregate);

    aggregate.seal = { id: 's-2' };
    await boxes.save(aggregate);
    expect(await box('b-1')).toBe('s-2');

    aggregate.seal = null;
    await boxes.save(aggregate);
    expect(await box('b-1')).toBe('');
    expect(await observer.manager.count(SealEntity)).toBe(0);
  });

  it('should reject a child of another aggregate, and write nothing even if the command goes on', async () => {
    const { boxes, command } = await start();
    await boxes.save(new Box('b-1', [tray(1, p1)], { id: 's-1' }));
    const other = new Box('b-2', [tray(1)]);
    await boxes.save(other);

    await command(async () => {
      other.trays = [tray(1, { id: 'p-1', name: 'taken' }), tray(2)];
      await expect(boxes.save(other)).rejects.toThrow('Part ["p-1"] belongs to another aggregate');
      other.trays = [tray(1)];
      other.seal = { id: 's-1' };
      await expect(boxes.save(other)).rejects.toThrow('Seal ["s-1"] belongs to another aggregate');
    });
    expect([await box('b-1'), await box('b-2')]).toStrictEqual(['1[p-1=a] s-1', '1[]']);

    other.seal = undefined;
    await boxes.save(other);
    expect(other.version).toBe(2);
  });

  it('should let only one of two concurrent aggregates store a new child id', async () => {
    const { boxes, command } = await start();
    const saved = deferred();
    const gate = deferred();
    const first = command(async () => {
      await boxes.save(new Box('b-1', [tray(1, p1)]));
      saved.resolve();
      await gate.promise;
    });
    await saved.promise;
    const second = boxes.save(new Box('b-2', [tray(1, { id: 'p-1', name: 'b' })]));
    second.catch(() => {});
    setTimeout(gate.resolve, 200);

    await first;
    await expect(second).rejects.toThrow('belongs to another aggregate');
    expect(await box('b-1')).toBe('1[p-1=a]');
  });

  it('should reject a repeated child, and children of a relation that is not declared', async () => {
    const { boxes, unit } = await start();
    const undeclared = new TypeOrmWriteRepository<OrderId, Box, IBoxModel>({
      unitOfWork: unit,
      eventBus: { publish: async () => {} } as unknown as IEventBus,
      entity: BoxEntity,
      mapper: { toDomain: ({ id }) => new Box(id), toPersistence: ({ id, trays, version }) => ({ id: id.toPrimitives(), version, trays: trays ?? [] }) },
    });

    await expect(boxes.save(new Box('b-1', [tray(1, p1), tray(2, p1)]))).rejects.toThrow('Part ["p-1"] is repeated');
    await expect(undeclared.save(new Box('b-1', [tray(1)]))).rejects.toThrow('Box.trays is not in the relations of its repository');
    expect(await observer.manager.count(BoxEntity)).toBe(0);
  });
});

describe('TypeOrmReadRepository', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 0, n));
  const plants: IPlant[] = [
    { id: 1, name: 'fern', height: 10, edible: false, plantedAt: day(1), origin: { country: 'ES', rank: 2 } },
    { id: 2, name: 'Fern', height: 20.5, edible: false, plantedAt: day(2), origin: { country: 'PT', rank: 10 } },
    { id: 3, name: null, height: null, edible: true, plantedAt: null, origin: null },
    { id: 4, name: '100%_\\ basil', height: 10, edible: true, plantedAt: day(3), origin: { country: 'ES', rank: null } },
    { id: 5, name: '100 basils', height: 30, edible: true, plantedAt: day(3), origin: { country: 'FR' } },
  ];

  const seeded = async () => {
    const { plants: repository, command, unit } = await start();
    await observer.manager.insert(PlantEntity, plants);
    const reference = new InMemoryReadRepository<number, IPlant>({ idOf: (plant) => plant.id });
    for (const plant of plants) reference.put(plant);
    return { repository, reference, command, unit };
  };

  it('should find a view by id, or null', async () => {
    const { repository } = await seeded();

    expect(await repository.findById(1)).toStrictEqual(plants[0]);
    expect(await repository.findById(9)).toBeNull();
  });

  const byId: ISort = { field: 'id', direction: 'asc' };
  const filters: IFilter[] = [
    { field: 'name', operator: 'eq', value: 'fern' },
    { field: 'name', operator: 'eq', value: null },
    { field: 'name', operator: 'neq', value: 'fern' },
    { field: 'name', operator: 'neq', value: null },
    { field: 'edible', operator: 'eq', value: false },
    { field: 'height', operator: 'gt', value: 10 },
    { field: 'height', operator: 'gte', value: 10 },
    { field: 'height', operator: 'lt', value: 20.5 },
    { field: 'height', operator: 'lte', value: 20.5 },
    { field: 'height', operator: 'gt', value: null },
    { field: 'plantedAt', operator: 'eq', value: day(2) },
    { field: 'plantedAt', operator: 'gte', value: day(2) },
    { field: 'id', operator: 'in', value: [1, 3, 9] },
    { field: 'id', operator: 'in', value: [] },
    { field: 'name', operator: 'in', value: ['fern', null] as string[] },
    { field: 'name', operator: 'contains', value: 'ern' },
    { field: 'name', operator: 'contains', value: 'F' },
    { field: 'name', operator: 'contains', value: '%' },
    { field: 'name', operator: 'contains', value: '_' },
    { field: 'name', operator: 'contains', value: '0%_\\' },
    { field: 'name', operator: 'contains', value: '' },
    { field: 'name', operator: 'contains', value: null },
    { field: 'name', operator: 'eq', value: "x' or '1'='1" },
    { field: 'name', operator: 'contains', value: "'; drop table plant; --" },
    { field: 'origin.country', operator: 'eq', value: 'ES' },
    { field: 'origin.country', operator: 'neq', value: 'ES' },
    { field: 'origin.country', operator: 'in', value: ['PT', 'FR'] },
    { field: 'origin.country', operator: 'in', value: [] },
    { field: 'origin.country', operator: 'contains', value: 'S' },
    { field: 'origin.country', operator: 'gt', value: 'ES' },
    { field: 'origin.country', operator: 'eq', value: "x' or '1'='1" },
    { field: 'origin.rank', operator: 'eq', value: 2 },
    { field: 'origin.rank', operator: 'eq', value: '2' },
    { field: 'origin.rank', operator: 'eq', value: null },
    { field: 'origin.rank', operator: 'neq', value: null },
    { field: 'origin.rank', operator: 'gt', value: 2 },
    { field: 'origin.rank', operator: 'gt', value: '1' },
    { field: 'origin.rank', operator: 'contains', value: '1' },
    { field: "origin.x' or '1'='1", operator: 'eq', value: null },
    { field: 'origin.a,b}', operator: 'neq', value: 'ES' },
    { field: 'origin', operator: 'eq', value: null },
  ];

  it.each(filters)('should filter as the in-memory repository: $field $operator $value', async (filter) => {
    const { repository, reference } = await seeded();
    const criteria = new Criteria({ filters: [filter], sorts: [byId] });

    expect(await repository.findByCriteria(criteria)).toStrictEqual(await reference.findByCriteria(criteria));
  });

  it('should filter by a number and a date of the query string, declared only by their type', async () => {
    const { repository } = await seeded();
    const fields = new FilterFieldRegistry({ height: 'number', plantedAt: 'date' });
    const query = 'filter[height][gt]=10&filter[plantedAt][lte]=2026-01-02';
    const criteria = parseCriteria(query, { fields, defaultPageSize: 10, maxPageSize: 50 });

    expect(criteria.filters.map(({ value }) => value)).toStrictEqual([10, day(2)]);
    expect((await repository.findByCriteria(criteria)).items).toStrictEqual([plants[1]]);
  });

  it.each<{ name: string; criteria: Criteria }>([
    { name: 'nothing', criteria: new Criteria() },
    {
      name: 'two filters on one field',
      criteria: new Criteria({
        filters: [
          { field: 'height', operator: 'gte', value: 10 },
          { field: 'height', operator: 'lt', value: 30 },
        ],
      }),
    },
    { name: 'nulls last, ascending', criteria: new Criteria({ sorts: [{ field: 'height', direction: 'asc' }] }) },
    { name: 'nulls last, descending', criteria: new Criteria({ sorts: [{ field: 'height', direction: 'desc' }] }) },
    { name: 'numbers inside JSON', criteria: new Criteria({ sorts: [{ field: 'origin.rank', direction: 'desc' }] }) },
    {
      name: 'two sorts',
      criteria: new Criteria({
        sorts: [
          { field: 'plantedAt', direction: 'desc' },
          { field: 'name', direction: 'desc' },
        ],
      }),
    },
    {
      name: 'a page, with ties',
      criteria: new Criteria({ sorts: [{ field: 'edible', direction: 'desc' }], pagination: { page: 2, pageSize: 2 } }),
    },
    { name: 'a page past the end', criteria: new Criteria({ pagination: { page: 9, pageSize: 2 } }) },
  ])('should order and page as the in-memory repository: $name', async ({ criteria }) => {
    const { repository, reference } = await seeded();

    expect(await repository.findByCriteria(criteria)).toStrictEqual(await reference.findByCriteria(criteria));
  });

  it('should break ties by the primary key', async () => {
    const { plants: repository } = await start();
    // Stored in reverse, so the order of the table does not hide a missing tie-breaker.
    for (const plant of [...plants].reverse()) await observer.manager.insert(PlantEntity, plant);

    const { items } = await repository.findByCriteria(new Criteria({ sorts: [{ field: 'edible', direction: 'desc' }] }));

    expect(items.map((plant) => plant.id)).toStrictEqual([3, 4, 5, 1, 2]);
  });

  const linesOfOrders = async () => {
    const { orders, unit } = await start();
    await orders.save(new Order('o-1', 'A', [{ id: 'l-1', product: 'fern', deliverTo: { city: 'Vigo' } }]));
    await orders.save(
      new Order('o-2', 'B', [
        { id: 'l-2', product: 'fern' },
        { id: 'l-3', product: 'moss', deliverTo: { city: 'Lugo' } },
      ]),
    );
    await orders.save(new Order('o-3', 'C'));
    return unit;
  };

  it('should filter and sort by a field of a relation and of an embeddable', async () => {
    const unit = await linesOfOrders();
    const lines = new TypeOrmReadRepository<string, ILine, string>({
      unitOfWork: unit,
      entity: OrderLineEntity,
      toView: (line) => line.id,
    });
    const find = async (filter: IFilter, sort: ISort) =>
      (await lines.findByCriteria(new Criteria({ filters: [filter], sorts: [sort], pagination: { page: 1, pageSize: 9 } }))).items;

    expect(
      await find({ field: 'order.code', operator: 'eq', value: 'B' }, { field: 'deliverTo.city', direction: 'desc' }),
    ).toStrictEqual(['l-3', 'l-2']);
    expect(
      await find({ field: 'deliverTo.city', operator: 'neq', value: 'Vigo' }, { field: 'order.code', direction: 'asc' }),
    ).toStrictEqual(['l-2', 'l-3']);
    expect(await find({ field: 'order', operator: 'eq', value: 'o-1' }, byId)).toStrictEqual(['l-1']);
  });

  it('should count and page by root rows when a relation is joined', async () => {
    const unit = await linesOfOrders();
    const views = new TypeOrmReadRepository<string, IOrderModel, string>({
      unitOfWork: unit,
      entity: OrderEntity,
      relations: ['lines'],
      toView: ({ id: orderId, lines }) =>
        `${orderId}[${lines
          .map((line) => line.id)
          .sort()
          .join()}]`,
    });
    const find = (criteria: ConstructorParameters<typeof Criteria>[0]) => views.findByCriteria(new Criteria(criteria));
    const sorts: ISort[] = [{ field: 'lines.product', direction: 'desc' }];

    expect(await find({ sorts, pagination: { page: 1, pageSize: 2 } })).toMatchObject({
      items: ['o-2[l-2,l-3]', 'o-1[l-1]'],
      total: 3,
    });
    expect(await find({ sorts, pagination: { page: 2, pageSize: 2 } })).toMatchObject({ items: ['o-3[]'], total: 3 });
    // The filter selects the orders; it does not cut their lines.
    expect(await find({ filters: [{ field: 'lines.product', operator: 'eq', value: 'fern' }] })).toMatchObject({
      items: ['o-1[l-1]', 'o-2[l-2,l-3]'],
      total: 2,
    });
    expect(await views.findById('o-2')).toBe('o-2[l-2,l-3]');
  });

  it.each(['$or', 'x; drop table plant', 'name.first', 'origin_country', '__proto__', 'constructor', 'name" or 1=1 --'])(
    'should reject a field that the entity does not have: %s',
    async (field) => {
      const { repository } = await seeded();
      const message = `Unknown field in a Criteria: ${field}`;

      await expect(repository.findByCriteria(new Criteria({ filters: [{ field, operator: 'eq', value: 'x' }] }))).rejects.toThrow(
        message,
      );
      await expect(repository.findByCriteria(new Criteria({ sorts: [{ field, direction: 'asc' }] }))).rejects.toThrow(message);
    },
  );

  it('should see what the running command wrote', async () => {
    const { repository, command, unit } = await seeded();

    await command(async () => {
      await unit.manager.update(PlantEntity, { id: 1 }, { name: 'oak' });
      expect((await repository.findById(1))?.name).toBe('oak');
      expect((await repository.findByCriteria(new Criteria({ filters: [{ field: 'name', operator: 'eq', value: 'oak' }] }))).total).toBe(
        1,
      );
    });
  });
});

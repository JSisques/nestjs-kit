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
import { defineEntity, EntityManager, MikroORM, p, UniqueConstraintViolationException } from '@mikro-orm/core';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { Inject, Injectable } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { COMMAND_BUS, CommandHandler, CqrsModule, EVENT_BUS, EventHandler } from '../cqrs/index.js';
import {
  MikroOrmPersistenceModule,
  MikroOrmReadRepository,
  MikroOrmUnitOfWork,
  MikroOrmWriteRepository,
  UNIT_OF_WORK,
  UNIT_OF_WORK_MIDDLEWARE,
} from './index.js';

class OrderId extends StringValueObject {}

interface IAddress {
  city: string;
  zip?: string;
}

interface ILine {
  id: string;
  product: string;
  deliverTo?: IAddress;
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
    public address?: IAddress,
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
}

const AddressEmbeddable = defineEntity({
  name: 'Address',
  embeddable: true,
  properties: { city: p.string(), zip: p.string().nullable() },
});

const OrderLineEntity = defineEntity({
  name: 'OrderLine',
  properties: {
    id: p.string().primary(),
    product: p.string(),
    deliverTo: () => p.embedded(AddressEmbeddable).nullable(),
    order: () => p.manyToOne(OrderEntity),
  },
});

const OrderEntity = defineEntity({
  name: 'Order',
  tableName: 'orders',
  properties: {
    id: p.string().primary(),
    code: p.string().unique(),
    version: p.integer(),
    address: () => p.embedded(AddressEmbeddable).nullable(),
    lines: () => p.oneToMany(OrderLineEntity).mappedBy('order').orphanRemoval().orderBy({ id: 'asc' }),
  },
});

const PlantEntity = defineEntity({
  name: 'Plant',
  properties: {
    id: p.integer().primary(),
    name: p.string().nullable(),
    height: p.double().nullable(),
    edible: p.boolean(),
    plantedAt: p.datetime().nullable(),
    origin: p.json<{ country: string }>().nullable(),
  },
});

interface IPlant {
  id: number;
  name: string | null;
  height: number | null;
  edible: boolean;
  plantedAt: Date | null;
  origin: { country: string } | null;
}

const orderMapper: IPersistenceMapper<Order, IOrderModel> = {
  toDomain: ({ id, code, lines }) =>
    new Order(
      id,
      code,
      lines.map((line) => ({ id: line.id, product: line.product })),
    ),
  toPersistence: ({ id, code, lines, address, version }) => ({ id: id.toPrimitives(), code, lines, address: address ?? null, version }),
};

@Injectable()
class OrderRepository extends MikroOrmWriteRepository<OrderId, Order, IOrderModel> {
  constructor(em: EntityManager, @Inject(UNIT_OF_WORK) unitOfWork: MikroOrmUnitOfWork, @Inject(EVENT_BUS) eventBus: IEventBus) {
    super({ em, unitOfWork, eventBus, entity: OrderEntity, mapper: orderMapper, populate: ['lines'] });
  }
}

@Injectable()
class PlantRepository extends MikroOrmReadRepository<number, IPlant, IPlant> {
  constructor(em: EntityManager) {
    super({ em, entity: PlantEntity, toView: (row) => row });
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
    const stored = await observer.em.fork().findOne(OrderEntity, event.aggregateId);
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
// A second ORM, with its own connections: it only sees what is committed.
let observer: MikroORM;
const apps: { close(): Promise<void> }[] = [];

const options = () => ({
  driver: PostgreSqlDriver,
  clientUrl: container.getConnectionUri(),
  entities: [OrderEntity, OrderLineEntity, PlantEntity],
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
  published.length = 0;
  failPublish = false;
  await observer.em.fork().nativeDelete(OrderLineEntity, {});
  await observer.em.fork().nativeDelete(OrderEntity, {});
  await observer.em.fork().nativeDelete(PlantEntity, {});
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const start = async () => {
  const app = await Test.createTestingModule({
    imports: [
      MikroOrmModule.forRoot(options()),
      MikroOrmPersistenceModule.forRoot(),
      CqrsModule.forRoot({ observability: false, commandMiddlewares: [UNIT_OF_WORK_MIDDLEWARE] }),
    ],
    providers: [OrderRepository, PlantRepository, WorkHandler, OrderChangedHandler],
  }).compile();
  apps.push(app);
  await app.init();
  const commands = app.get<ICommandBus>(COMMAND_BUS);
  return {
    em: app.get(EntityManager),
    orders: app.get(OrderRepository),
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

const committed = async () =>
  (await observer.em.fork().find(OrderEntity, {}, { orderBy: { id: 'asc' }, populate: ['lines'] })).map(
    ({ id: orderId, code, version, lines }) =>
      `${orderId}:${code}@${version}[${lines.map((line) => `${line.id}=${line.product}`).join()}]`,
  );

const deferred = () => {
  let resolve = (): void => {};
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
};

describe('MikroOrmWriteRepository', () => {
  it('should store a new aggregate with its children at version 1, and find it again', async () => {
    const { orders } = await start();
    const order = new Order('o-1', 'A', [{ id: 'l-1', product: 'fern' }]);

    await orders.save(order);

    expect(order.version).toBe(1);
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
  });

  it.each([
    ['a new aggregate', false, ['o-1:A@1[l-1=fern]']],
    ['a stored aggregate', true, ['o-1:A@1[l-1=fern]', 'o-2:B@1[]']],
  ])('should reject a child of another aggregate in %s, and change nothing', async (_, isStored, expected) => {
    const { orders } = await start();
    await orders.save(new Order('o-1', 'A', [{ id: 'l-1', product: 'fern' }]));
    const other = new Order('o-2', 'B');
    if (isStored) await orders.save(other);

    other.lines = [{ id: 'l-1', product: 'taken' }];
    await expect(orders.save(other)).rejects.toThrow(UniqueConstraintViolationException);

    expect(await committed()).toStrictEqual(expected);
  });

  it('should reject a child of another aggregate that the same command has loaded', async () => {
    const { orders, command } = await start();
    await orders.save(new Order('o-1', 'A', [{ id: 'l-1', product: 'fern' }]));

    const work = command(async () => {
      const owner = await load(orders, 'o-1');
      await orders.save(new Order('o-2', 'B', owner.lines));
    });

    await expect(work).rejects.toThrow(UniqueConstraintViolationException);
    expect(await committed()).toStrictEqual(['o-1:A@1[l-1=fern]']);
  });

  it('should replace a value object, not merge it, in the aggregate and in its children', async () => {
    const { orders } = await start();
    const address = { city: 'Madrid', zip: '28001' };
    const order = new Order('o-1', 'A', [{ id: 'l-1', product: 'fern', deliverTo: address }], address);
    await orders.save(order);

    order.address = { city: 'Lugo' };
    order.lines = [{ id: 'l-1', product: 'fern', deliverTo: { city: 'Vigo' } }];
    await orders.save(order);

    const stored = await observer.em.fork().findOneOrFail(OrderEntity, 'o-1', { populate: ['lines'] });
    expect(stored.address).toMatchObject({ city: 'Lugo', zip: null });
    expect(stored.lines[0]?.deliverTo).toMatchObject({ city: 'Vigo', zip: null });
  });

  it('should reject a stale save, store and publish nothing, and keep the events', async () => {
    const { orders } = await start();
    await orders.save(new Order('o-1', 'A'));
    const stale = await load(orders, 'o-1');
    await orders.save((await load(orders, 'o-1')).change('B'));
    published.length = 0;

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

    await expect(orders.save(new Order('o-2', 'A'))).rejects.toBeInstanceOf(UniqueConstraintViolationException);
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

  it('should reject more duplicates at once than the pool has connections', async () => {
    const { orders, command } = await start();
    await orders.save(new Order('o-1', 'A'));

    const create = (n: number) => command(() => orders.save(new Order('o-1', `${n}`)));
    const results = await Promise.allSettled(Array.from({ length: 20 }, (_, n) => create(n)));

    for (const result of results) expect(result).toMatchObject({ status: 'rejected', reason: { code: 'VERSION_CONFLICT' } });
    expect(await committed()).toStrictEqual(['o-1:A@1[]']);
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
    expect(await observer.em.fork().count(OrderLineEntity)).toBe(0);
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

  it('should see what the command changed through the injected EntityManager', async () => {
    const { orders, command, em } = await start();
    await orders.save(new Order('o-1', 'A'));

    await command(async () => {
      (await em.findOneOrFail(OrderEntity, 'o-1')).code = 'B';
      expect((await load(orders, 'o-1')).code).toBe('B');
    });
  });
});

describe('MikroOrmReadRepository', () => {
  const day = (n: number) => new Date(Date.UTC(2026, 0, n));
  const plants: IPlant[] = [
    { id: 1, name: 'fern', height: 10, edible: false, plantedAt: day(1), origin: { country: 'ES' } },
    { id: 2, name: 'Fern', height: 20.5, edible: false, plantedAt: day(2), origin: { country: 'PT' } },
    { id: 3, name: null, height: null, edible: true, plantedAt: null, origin: null },
    { id: 4, name: '100%_\\ basil', height: 10, edible: true, plantedAt: day(3), origin: { country: 'ES' } },
    { id: 5, name: '100 basils', height: 30, edible: true, plantedAt: day(3), origin: { country: 'FR' } },
  ];

  const seeded = async () => {
    const { plants: repository, command, em } = await start();
    await observer.em.fork().insertMany(PlantEntity, plants);
    const reference = new InMemoryReadRepository<number, IPlant>({ idOf: (plant) => plant.id });
    for (const plant of plants) reference.put(plant);
    return { repository, reference, command, em };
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
    { field: 'name', operator: 'contains', value: 'ern' },
    { field: 'name', operator: 'contains', value: 'F' },
    { field: 'name', operator: 'contains', value: '%' },
    { field: 'name', operator: 'contains', value: '_' },
    { field: 'name', operator: 'contains', value: '0%_\\' },
    { field: 'name', operator: 'contains', value: '' },
    { field: 'name', operator: 'contains', value: null },
    { field: 'origin.country', operator: 'eq', value: 'ES' },
    { field: 'origin.country', operator: 'neq', value: 'ES' },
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
    for (const plant of [...plants].reverse()) await observer.em.fork().insert(PlantEntity, plant);

    const { items } = await repository.findByCriteria(new Criteria({ sorts: [{ field: 'edible', direction: 'desc' }] }));

    expect(items.map((plant) => plant.id)).toStrictEqual([3, 4, 5, 1, 2]);
  });

  it('should filter and sort by a field of a relation and of an embeddable', async () => {
    const { orders, em } = await start();
    const lines = new MikroOrmReadRepository<string, { id: string }, string>({ em, entity: OrderLineEntity, toView: ({ id }) => id });
    await orders.save(new Order('o-1', 'A', [{ id: 'l-1', product: 'fern', deliverTo: { city: 'Vigo' } }]));
    await orders.save(
      new Order('o-2', 'B', [
        { id: 'l-2', product: 'fern' },
        { id: 'l-3', product: 'fern', deliverTo: { city: 'Lugo' } },
      ]),
    );
    const find = async (filter: IFilter, sort: ISort) =>
      (await lines.findByCriteria(new Criteria({ filters: [filter], sorts: [sort], pagination: { page: 1, pageSize: 9 } }))).items;

    expect(
      await find({ field: 'order.code', operator: 'eq', value: 'B' }, { field: 'deliverTo.city', direction: 'desc' }),
    ).toStrictEqual(['l-3', 'l-2']);
    expect(
      await find({ field: 'deliverTo.city', operator: 'neq', value: 'Vigo' }, { field: 'order.code', direction: 'asc' }),
    ).toStrictEqual(['l-2', 'l-3']);
  });

  it('should reject a field that the entity does not have', async () => {
    const { repository } = await seeded();

    await expect(
      repository.findByCriteria(new Criteria({ filters: [{ field: '$or', operator: 'eq', value: 'x' }] })),
    ).rejects.toThrow();
    await expect(repository.findByCriteria(new Criteria({ sorts: [{ field: 'x; drop', direction: 'asc' }] }))).rejects.toThrow();
  });

  it('should see what the running command changed through the injected EntityManager', async () => {
    const { repository, command, em } = await seeded();

    await command(async () => {
      (await em.findOneOrFail(PlantEntity, 1)).name = 'oak';
      expect((await repository.findById(1))?.name).toBe('oak');
    });
  });
});

import 'reflect-metadata';

import {
  generateIntegrationEvent,
  type IDeadLetterQueue,
  type IMessageConsumer,
  type IntegrationEvent,
  type IOutbox,
} from '@jsisques/ddd-kit/application';
import { Inject } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { EntitySchema, type DataSourceOptions } from 'typeorm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { IntegrationEventHandler, MESSAGE_CONSUMER, MessagingModule } from '../messaging/index.js';
import {
  DEAD_LETTER_QUEUE,
  DeadLetterMessageEntity,
  InboxMessageEntity,
  OUTBOX,
  OutboxMessageEntity,
  TypeOrmPersistenceModule,
  TypeOrmUnitOfWork,
  UNIT_OF_WORK,
} from './index.js';

let database: StartedPostgreSqlContainer;
let redis: StartedRedisContainer;

beforeAll(async () => {
  [database, redis] = await Promise.all([
    new PostgreSqlContainer('postgres:18-alpine').start(),
    new RedisContainer('redis:8-alpine').start(),
  ]);
}, 300_000);

afterAll(async () => {
  await Promise.all([database?.stop(), redis?.stop()]);
}, 60_000);

const contract = {
  name: 'order.placed',
  version: 1,
  payload: { '~standard': { version: 1 as const, vendor: 'test', validate: (value: unknown) => ({ value }) } },
};

const Item = new EntitySchema<{ id: string }>({ name: 'Item', columns: { id: { type: 'text', primary: true } } });

it('should take an event from the outbox in PostgreSQL to a handler in a run, and its dead letter back', async () => {
  const handled: IntegrationEvent[] = [];
  const warnings = vi.spyOn(console, 'warn');
  let fails = true;

  @IntegrationEventHandler(contract)
  class OrderPlacedHandler {
    constructor(@Inject(UNIT_OF_WORK) private readonly unitOfWork: TypeOrmUnitOfWork) {}

    async handle(event: IntegrationEvent): Promise<void> {
      await this.unitOfWork.run(async () => {
        await this.unitOfWork.manager.insert(Item, { id: event.eventId });
        if (fails) throw new Error('failed');
      });
      handled.push(event);
    }
  }

  const orm: DataSourceOptions = {
    type: 'postgres',
    url: database.getConnectionUri(),
    entities: [Item, OutboxMessageEntity, InboxMessageEntity, DeadLetterMessageEntity],
    synchronize: true,
  };
  const app = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot(orm),
      TypeOrmPersistenceModule.forRoot(),
      MessagingModule.forRoot({
        backend: { type: 'redis', host: redis.getHost(), port: redis.getMappedPort(6379) },
        relay: { queues: ['orders'], intervalMs: 20 },
        consumer: { queue: 'orders', retry: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 1 } },
      }),
    ],
    providers: [OrderPlacedHandler],
  }).compile();
  await app.init();

  try {
    const outbox = app.get<IOutbox>(OUTBOX);
    const deadLetters = app.get<IDeadLetterQueue>(DEAD_LETTER_QUEUE);
    const unitOfWork = app.get<TypeOrmUnitOfWork>(UNIT_OF_WORK);
    const sent = generateIntegrationEvent({ name: 'order.placed', occurredAt: new Date(), payload: { n: 1 } });

    await unitOfWork.run(() => outbox.append(sent));

    await vi.waitFor(async () => expect(await deadLetters.readAll()).toHaveLength(1), { timeout: 10_000 });
    const [entry] = await deadLetters.readAll();
    expect(entry).toMatchObject({ event: sent, attempts: 2, lastError: { message: 'failed' } });
    // The handler can be done before the relay has marked the entry.
    await vi.waitFor(async () => expect(await outbox.readPending()).toStrictEqual([]));

    // The claim is released after the dead letter is recorded, and until then a replay is rejected.
    await vi.waitFor(async () => expect(await unitOfWork.manager.count(InboxMessageEntity)).toBe(0));

    fails = false;
    const consumer = app.get<IMessageConsumer>(MESSAGE_CONSUMER);
    // Replayed from a run, and then again as a duplicate.
    await unitOfWork.run(() => consumer.deliver(entry!.event));
    await consumer.deliver(entry!.event);
    await deadLetters.remove(entry!.id);

    expect(handled).toStrictEqual([sent]);
    expect(await unitOfWork.manager.count(Item)).toBe(1);
    expect(await deadLetters.readAll()).toStrictEqual([]);
    // Neither the relay nor the consumer met a manager of a run that had ended.
    expect(warnings.mock.calls.flat().join(' ')).not.toMatch(/Outbox relay failed|delivered again|could not be released/);
  } finally {
    await app.close();
  }
}, 60_000);

import 'reflect-metadata';

import {
  generateIntegrationEvent,
  type IDeadLetterQueue,
  type IMessageConsumer,
  type IntegrationEvent,
  type IOutbox,
} from '@jsisques/ddd-kit/application';
import { MikroORM } from '@mikro-orm/core';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { IntegrationEventHandler, MESSAGE_CONSUMER, MessagingModule } from '../messaging/index.js';
import {
  DEAD_LETTER_QUEUE,
  DeadLetterMessageEntity,
  InboxMessageEntity,
  MikroOrmPersistenceModule,
  MikroOrmUnitOfWork,
  OUTBOX,
  OutboxMessageEntity,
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

it('should take an event from the outbox in PostgreSQL to a handler, and its dead letter back', async () => {
  const handled: IntegrationEvent[] = [];
  let fails = true;

  @IntegrationEventHandler(contract)
  class OrderPlacedHandler {
    async handle(event: IntegrationEvent): Promise<void> {
      if (fails) throw new Error('failed');
      handled.push(event);
    }
  }

  const entities = [OutboxMessageEntity, InboxMessageEntity, DeadLetterMessageEntity];
  const orm = { driver: PostgreSqlDriver, clientUrl: database.getConnectionUri(), entities };
  const schema = await MikroORM.init(orm);
  await schema.schema.create();
  await schema.close(true);
  const app = await Test.createTestingModule({
    imports: [
      MikroOrmModule.forRoot(orm),
      MikroOrmPersistenceModule.forRoot(),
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
    const sent = generateIntegrationEvent({ name: 'order.placed', occurredAt: new Date(), payload: { n: 1 } });

    await app.get<MikroOrmUnitOfWork>(UNIT_OF_WORK).run(() => outbox.append(sent));

    await vi.waitFor(async () => expect(await deadLetters.readAll()).toHaveLength(1), { timeout: 10_000 });
    const [entry] = await deadLetters.readAll();
    expect(entry).toMatchObject({ event: sent, attempts: 2, lastError: { message: 'failed' } });
    // The handler can be done before the relay has marked the entry.
    await vi.waitFor(async () => expect(await outbox.readPending()).toStrictEqual([]));

    // The claim is released after the dead letter is recorded, and until then a replay is rejected.
    await vi.waitFor(async () => expect(await app.get(MikroORM).em.fork().count(InboxMessageEntity)).toBe(0));

    fails = false;
    const consumer = app.get<IMessageConsumer>(MESSAGE_CONSUMER);
    await consumer.deliver(entry!.event);
    await consumer.deliver(entry!.event);
    await deadLetters.remove(entry!.id);

    expect(handled).toStrictEqual([sent]);
    expect(await deadLetters.readAll()).toStrictEqual([]);
  } finally {
    await app.close();
  }
}, 60_000);

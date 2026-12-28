import 'reflect-metadata';

import {
  Command,
  generateIntegrationEvent,
  Query,
  type ICommandBus,
  type ICommandHandler,
  type IDeadLetterQueue,
  type IEventBus,
  type ILogger,
  type IMessageConsumer,
  type IntegrationEvent,
  type IOutbox,
  type IQueryBus,
  type IQueryHandler,
} from '@jsisques/ddd-kit/application';
import { Inject } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { COMMAND_BUS, CommandHandler, CqrsModule, EVENT_BUS, QUERY_BUS, QueryHandler } from '../cqrs/index.js';
import { LOGGER, LoggingModule } from '../logging/index.js';
import { IntegrationEventHandler, MESSAGE_CONSUMER, MessagingModule, type IMessagingOptions } from '../messaging/index.js';
import {
  DEAD_LETTER_QUEUE,
  DeadLetterMessageEntity,
  InboxMessageEntity,
  OUTBOX,
  OutboxMessageEntity,
  TypeOrmPersistenceModule,
  TypeOrmUnitOfWork,
  UNIT_OF_WORK,
} from '../typeorm/index.js';
import { TracingModule } from './index.js';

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

const orderPlaced = (failures = 0) =>
  generateIntegrationEvent({ name: 'order.placed', occurredAt: new Date(), payload: { failures } });

class PlaceOrder extends Command<void> {
  constructor(readonly event: IntegrationEvent) {
    super();
  }
}

class GetOrder extends Query<number> {}

@CommandHandler(PlaceOrder)
class PlaceOrderHandler implements ICommandHandler<PlaceOrder> {
  constructor(
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: TypeOrmUnitOfWork,
    @Inject(OUTBOX) private readonly outbox: IOutbox,
    @Inject(LOGGER) private readonly logger: ILogger,
  ) {}

  async execute({ event }: PlaceOrder): Promise<void> {
    await this.unitOfWork.run(() => this.outbox.append(event));
    this.logger.log('info', 'placed');
  }
}

@QueryHandler(GetOrder)
class GetOrderHandler implements IQueryHandler<GetOrder> {
  async execute(): Promise<number> {
    return 1;
  }
}

const handled: IntegrationEvent[] = [];
/** How many times the handler still fails for each event. */
const failures = new Map<string, number>();

@IntegrationEventHandler(contract)
class OrderPlacedHandler {
  async handle(event: IntegrationEvent<unknown>): Promise<void> {
    const left = failures.get(event.eventId) ?? (event.payload as { failures: number }).failures;
    failures.set(event.eventId, left - 1);
    if (left > 0) throw new Error('failed');
    handled.push(event);
  }
}

const entries: Record<string, unknown>[] = [];

const start = async (messaging: Omit<IMessagingOptions, 'backend'>): Promise<TestingModule> => {
  const app = await Test.createTestingModule({
    imports: [
      TracingModule,
      LoggingModule.forRoot({ destination: { write: (line: string) => void entries.push(JSON.parse(line) as Record<string, unknown>) } }),
      TypeOrmModule.forRoot({
        type: 'postgres',
        url: database.getConnectionUri(),
        entities: [OutboxMessageEntity, InboxMessageEntity, DeadLetterMessageEntity],
        synchronize: true,
      }),
      TypeOrmPersistenceModule.forRoot(),
      CqrsModule.forRoot(),
      MessagingModule.forRoot({ backend: { type: 'redis', host: redis.getHost(), port: redis.getMappedPort(6379) }, ...messaging }),
    ],
    providers: [PlaceOrderHandler, GetOrderHandler, OrderPlacedHandler],
  }).compile();
  await app.init();
  return app;
};

// First, while nothing is registered: an SDK stays for the tests after it.
describe('TracingModule without an SDK', () => {
  it('should leave the buses, the outbox and the logs as they were', async () => {
    const app = await start({});

    try {
      const outbox = app.get<IOutbox>(OUTBOX);
      const sent = orderPlaced();

      await app.get<ICommandBus>(COMMAND_BUS).dispatch(new PlaceOrder(sent));
      await expect(app.get<IQueryBus>(QUERY_BUS).ask(new GetOrder())).resolves.toBe(1);
      await app.get<IEventBus>(EVENT_BUS).publish([]);

      const [entry] = await outbox.readPending();
      expect(entry?.event).toStrictEqual(sent);
      await outbox.markSent(entry!.id);
      const placed = entries.find((each) => each['msg'] === 'placed')!;
      expect(Object.keys(placed).sort()).toStrictEqual(['correlationId', 'hostname', 'level', 'msg', 'pid', 'time']);
    } finally {
      await app.close();
    }
  }, 60_000);
});

describe('TracingModule with an SDK', () => {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

  beforeAll(() => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    propagation.setGlobalPropagator(
      new CompositePropagator({ propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()] }),
    );
    trace.setGlobalTracerProvider(provider);
  });

  afterAll(async () => {
    await provider.shutdown();
    trace.disable();
    propagation.disable();
    context.disable();
  });

  it('should store an event with its own toJSON as it does without a trace', async () => {
    const app = await start({});
    const event = Object.assign(Object.create({ toJSON: () => ({ ...orderPlaced(), payload: 'public' }) }), orderPlaced()) as IntegrationEvent;

    try {
      const outbox = app.get<IOutbox>(OUTBOX);

      await trace.getTracer('app').startActiveSpan('append', async (span) => {
        await app.get<TypeOrmUnitOfWork>(UNIT_OF_WORK).run(() => outbox.append(event));
        span.end();
      });

      const [entry] = await outbox.readPending();
      expect(entry?.event).toMatchObject({ payload: 'public', traceContext: { traceparent: expect.any(String) } });
      await outbox.markSent(entry!.id);
    } finally {
      await app.close();
    }
  }, 60_000);

  it('should continue the trace of the command in the consumer, after a retry and a replay', async () => {
    const app = await start({
      relay: { queues: ['orders'], intervalMs: 20 },
      consumer: { queue: 'orders', retry: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 1 } },
    });

    try {
      const commands = app.get<ICommandBus>(COMMAND_BUS);
      const outbox = app.get<IOutbox>(OUTBOX);
      const deadLetters = app.get<IDeadLetterQueue>(DEAD_LETTER_QUEUE);
      const unitOfWork = app.get<TypeOrmUnitOfWork>(UNIT_OF_WORK);
      const consumerSpans = () => exporter.getFinishedSpans().filter((span) => span.name === 'OrderPlacedHandler');
      const commandSpan = () => exporter.getFinishedSpans().filter((span) => span.name === 'PlaceOrderHandler').at(-1)!;
      const expectTraceOf = (command: ReturnType<typeof commandSpan>, codes: SpanStatusCode[]) => {
        expect(consumerSpans().map((span) => span.status.code)).toStrictEqual(codes);
        for (const span of consumerSpans()) {
          expect(span.kind).toBe(SpanKind.CONSUMER);
          expect(span.spanContext().traceId).toBe(command.spanContext().traceId);
          expect(span.parentSpanContext?.spanId).toBe(command.spanContext().spanId);
        }
      };

      const retried = orderPlaced(1);
      await commands.dispatch(new PlaceOrder(retried));
      await vi.waitFor(() => expect(handled).toStrictEqual([retried]), { timeout: 10_000 });
      await vi.waitFor(() => expectTraceOf(commandSpan(), [SpanStatusCode.ERROR, SpanStatusCode.UNSET]));

      exporter.reset();
      handled.length = 0;
      const dead = orderPlaced(2);
      const baggage = propagation.createBaggage({ token: { value: 's3cret' } });
      await context.with(propagation.setBaggage(context.active(), baggage), () => commands.dispatch(new PlaceOrder(dead)));
      await vi.waitFor(async () => expect(await deadLetters.readAll()).toHaveLength(1), { timeout: 10_000 });
      const [entry] = await deadLetters.readAll();
      // Only what continues the trace: the baggage can hold private data.
      expect(entry?.event).toStrictEqual({ ...dead, traceContext: { traceparent: expect.stringContaining(commandSpan().spanContext().traceId) } });
      expectTraceOf(commandSpan(), [SpanStatusCode.ERROR, SpanStatusCode.ERROR]);
      // The claim is released after the dead letter is recorded, and until then a replay is rejected.
      await vi.waitFor(async () => expect(await unitOfWork.manager.count(InboxMessageEntity)).toBe(1));
      await app.get<IMessageConsumer>(MESSAGE_CONSUMER).deliver(entry!.event);
      await deadLetters.remove(entry!.id);
      expectTraceOf(commandSpan(), [SpanStatusCode.ERROR, SpanStatusCode.ERROR, SpanStatusCode.UNSET]);
      expect(handled).toStrictEqual([dead]);

      // As stored before this version, and with a trace that someone broke.
      handled.length = 0;
      const before = orderPlaced();
      const broken = orderPlaced();
      await unitOfWork.run(() => outbox.append(before));
      await unitOfWork.run(() => outbox.append({ ...broken, traceContext: { traceparent: 5 } } as IntegrationEvent));
      await vi.waitFor(() => expect(handled).toStrictEqual([before, broken]), { timeout: 10_000 });
      expect(await deadLetters.readAll()).toStrictEqual([]);
    } finally {
      await app.close();
    }
  }, 60_000);
});

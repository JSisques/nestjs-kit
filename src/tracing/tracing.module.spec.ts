import 'reflect-metadata';

import {
  Command,
  generateIntegrationEvent,
  Query,
  type IBusMiddleware,
  type ICommandBus,
  type ICommandHandler,
  type IDeadLetterQueue,
  type IEventBus,
  type IEventHandler,
  type ILogger,
  type IMessageConsumer,
  type IntegrationEvent,
  type IQueryBus,
  type IQueryHandler,
} from '@jsisques/ddd-kit/application';
import { DomainEvent, generateEventMetadata } from '@jsisques/ddd-kit/domain';
import { InMemoryDeadLetterQueue, InMemoryInbox } from '@jsisques/ddd-kit/infrastructure';
import { Global, Inject, Injectable, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import { context, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';

import { ContextModule } from '../context/index.js';
import { COMMAND_BUS, CommandHandler, CqrsModule, EVENT_BUS, EventHandler, QUERY_BUS, QueryHandler } from '../cqrs/index.js';
import { LOGGER, LoggingModule } from '../logging/index.js';
import { DEAD_LETTER_QUEUE, INBOX, IntegrationEventHandler, MESSAGE_CONSUMER, MessagingModule, OUTBOX } from '../messaging/index.js';
import { trpc, TrpcModule } from '../trpc/index.js';
import { TracingModule } from './index.js';

type Entry = Record<string, unknown>;

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
const propagator = new CompositePropagator({ propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()] });

const entries: Entry[] = [];
const handled: IntegrationEvent[] = [];
/** The keys of the active baggage in each run of the consumer. */
const baggages: (string[] | undefined)[] = [];
const apps: TestingModule[] = [];

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(propagator);
  trace.setGlobalTracerProvider(provider);
});

afterAll(async () => {
  await provider.shutdown();
  trace.disable();
  propagation.disable();
  context.disable();
});

beforeEach(() => {
  exporter.reset();
  entries.length = 0;
  handled.length = 0;
  baggages.length = 0;
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const spans = (): ReadableSpan[] => exporter.getFinishedSpans();
const span = (name: string): ReadableSpan => {
  const found = spans().filter((each) => each.name === name);
  expect(found, name).toHaveLength(1);
  return found[0]!;
};
const idOf = (each: ReadableSpan) => each.spanContext().spanId;
const parentOf = (each: ReadableSpan) => each.parentSpanContext?.spanId;

class PlaceOrder extends Command<void> {
  constructor(readonly secret = '') {
    super();
  }
}

class UnknownCommand extends Command<void> {}

class GetOrder extends Query<number> {
  constructor(readonly fails = false) {
    super();
  }
}

class OrderPlaced extends DomainEvent<{ readonly fails: boolean }> {
  static readonly EVENT_NAME = 'order.placed';
}

const orderPlaced = (fails = false) =>
  new OrderPlaced(generateEventMetadata({ occurredAt: new Date(), aggregateId: 'o-1', aggregateType: 'Order', aggregateVersion: 1 }), { fails });

const failure = new TypeError('boom');

@CommandHandler(PlaceOrder)
class PlaceOrderHandler implements ICommandHandler<PlaceOrder> {
  constructor(
    @Inject(QUERY_BUS) private readonly queries: IQueryBus,
    @Inject(EVENT_BUS) private readonly events: IEventBus,
    @Inject(LOGGER) private readonly logger: ILogger,
  ) {}

  async execute({ secret }: PlaceOrder): Promise<void> {
    if (secret) throw new Error(secret);
    this.logger.log('info', 'placing');
    await this.queries.ask(new GetOrder());
    await this.events.publish([orderPlaced()]);
  }
}

@QueryHandler(GetOrder)
class GetOrderHandler implements IQueryHandler<GetOrder> {
  async execute({ fails }: GetOrder): Promise<number> {
    if (fails) throw failure;
    return 1;
  }
}

@EventHandler(OrderPlaced)
class AuditHandler implements IEventHandler<OrderPlaced> {
  constructor(@Inject(LOGGER) private readonly logger: ILogger) {}

  async handle({ data: { fails } }: OrderPlaced): Promise<void> {
    this.logger.log('info', 'audit');
    if (fails) throw failure;
  }
}

@EventHandler(OrderPlaced)
class NotifyHandler implements IEventHandler<OrderPlaced> {
  async handle(): Promise<void> {}
}

// Stands for a unit of work, which commits after the handler.
@Injectable()
class CommitMiddleware implements IBusMiddleware<Command<unknown>> {
  async handle<T>(_message: Command<unknown>, next: () => Promise<T>): Promise<T> {
    const result = await next();
    trace.getTracer('app').startSpan('commit').end();
    return result;
  }
}

const contract = {
  name: 'order.shipped',
  version: 1,
  payload: {
    '~standard': {
      version: 1 as const,
      vendor: 'test',
      validate: (value: unknown) => (value === 'bad' ? { issues: [{ message: 'bad' }] } : { value }),
    },
  },
};

@IntegrationEventHandler(contract)
class OrderShippedHandler {
  async handle(event: IntegrationEvent): Promise<void> {
    baggages.push(propagation.getActiveBaggage()?.getAllEntries().map(([key]) => key));
    handled.push(event);
  }
}

@Global()
@Module({
  providers: [
    // Only the relay uses it.
    { provide: OUTBOX, useValue: {} },
    { provide: INBOX, useFactory: () => new InMemoryInbox() },
    { provide: DEAD_LETTER_QUEUE, useFactory: () => new InMemoryDeadLetterQueue() },
  ],
  exports: [OUTBOX, INBOX, DEAD_LETTER_QUEUE],
})
class PersistenceModule {}

const start = async () => {
  const app = await Test.createTestingModule({
    imports: [
      TracingModule,
      LoggingModule.forRoot({ destination: { write: (line: string) => void entries.push(JSON.parse(line) as Entry) } }),
      CqrsModule.forRoot({ commandMiddlewares: [CommitMiddleware] }),
      PersistenceModule,
      MessagingModule.forRoot({ backend: { type: 'redis' } }),
    ],
    providers: [CommitMiddleware, PlaceOrderHandler, GetOrderHandler, AuditHandler, NotifyHandler, OrderShippedHandler],
  }).compile();
  apps.push(app);
  await app.init();
  return {
    commands: app.get<ICommandBus>(COMMAND_BUS),
    queries: app.get<IQueryBus>(QUERY_BUS),
    events: app.get<IEventBus>(EVENT_BUS),
    logger: app.get<ILogger>(LOGGER),
    consumer: app.get<IMessageConsumer>(MESSAGE_CONSUMER),
    deadLetters: app.get<IDeadLetterQueue>(DEAD_LETTER_QUEUE),
  };
};

it('should give one trace with nested spans named as the handlers, around the middlewares', async () => {
  const { commands } = await start();

  await commands.dispatch(new PlaceOrder());

  const command = span('PlaceOrderHandler');
  expect(spans()).toHaveLength(5);
  expect(parentOf(command)).toBeUndefined();
  for (const name of ['GetOrderHandler', 'AuditHandler', 'NotifyHandler', 'commit']) {
    expect(parentOf(span(name)), name).toBe(idOf(command));
    expect(span(name).spanContext().traceId).toBe(command.spanContext().traceId);
  }
  for (const each of spans()) {
    expect(each.kind).toBe(SpanKind.INTERNAL);
    expect(each.status.code).toBe(SpanStatusCode.UNSET);
    expect(each.attributes).toStrictEqual({});
  }
});

it('should name the span of a command that no decorated handler takes as the message', async () => {
  const { commands } = await start();

  await expect(commands.dispatch(new UnknownCommand())).rejects.toThrow('UnknownCommand');

  expect(span('UnknownCommand').status).toStrictEqual({ code: SpanStatusCode.ERROR });
});

it.each([
  ['command', 'PlaceOrderHandler', 'Error'],
  ['query', 'GetOrderHandler', 'TypeError'],
  ['event', 'AuditHandler', 'TypeError'],
])('should mark the span of a failing %s handler and throw the same error', async (kind, name, type) => {
  const { commands, queries, events } = await start();
  const run = {
    command: () => commands.dispatch(new PlaceOrder('boom')),
    query: () => queries.ask(new GetOrder(true)),
    event: () => events.publish([orderPlaced(true)]),
  }[kind as 'command' | 'query' | 'event'];

  const error: unknown = await run().catch((caught: unknown) => caught);

  if (kind === 'command') expect(error).toMatchObject({ message: 'boom' });
  else expect(error).toBe(failure);
  expect(span(name).status).toStrictEqual({ code: SpanStatusCode.ERROR });
  expect(span(name).attributes).toStrictEqual({ 'error.type': type });
  expect(span(name).events).toStrictEqual([]);
});

it('should keep the messages, payloads and baggage out of the spans', async () => {
  const { commands } = await start();
  const baggage = propagation.createBaggage({ token: { value: 's3cret' } });

  await context.with(propagation.setBaggage(context.active(), baggage), () =>
    expect(commands.dispatch(new PlaceOrder('s3cret'))).rejects.toThrow('s3cret'),
  );

  const exported = spans().map(({ name, attributes, events, status, links }) => ({ name, attributes, events, status, links }));
  expect(exported).not.toStrictEqual([]);
  expect(JSON.stringify(exported)).not.toContain('s3cret');
});

it('should write the ids of the active span in the logs, and nothing new outside of one', async () => {
  const { commands, logger } = await start();

  await commands.dispatch(new PlaceOrder());
  logger.log('info', 'outside');

  const ids = (name: string) => ({ trace_id: span(name).spanContext().traceId, span_id: idOf(span(name)) });
  const byMessage = (msg: string) => entries.find((entry) => entry['msg'] === msg);
  expect(byMessage('placing')).toMatchObject(ids('PlaceOrderHandler'));
  expect(byMessage('audit')).toMatchObject(ids('AuditHandler'));
  // The observability entry of the bus is inside the span too.
  expect(byMessage('PlaceOrder success')).toMatchObject(ids('PlaceOrderHandler'));
  expect(Object.keys(byMessage('outside')!).sort()).toStrictEqual(['hostname', 'level', 'msg', 'pid', 'time']);
});

const shipped = (traceContext?: unknown, payload: unknown = 'ok') => {
  const event = generateIntegrationEvent({ name: 'order.shipped', occurredAt: new Date(), payload });
  return { sent: event, raw: traceContext === undefined ? event : ({ ...event, traceContext } as IntegrationEvent) };
};

const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
const PARENT_ID = 'b7ad6b7169203331';

it('should continue the trace of the event in a consumer span, without handing it to the handler', async () => {
  const { consumer } = await start();
  const { sent, raw } = shipped({ traceparent: `00-${TRACE_ID}-${PARENT_ID}-01` });

  await consumer.deliver(raw);

  expect(span('OrderShippedHandler').kind).toBe(SpanKind.CONSUMER);
  expect(span('OrderShippedHandler').spanContext().traceId).toBe(TRACE_ID);
  expect(parentOf(span('OrderShippedHandler'))).toBe(PARENT_ID);
  expect(handled).toStrictEqual([sent]);
});

it('should not take baggage from the event, and keep that of the caller', async () => {
  const { consumer } = await start();
  const planted = { traceparent: `00-${TRACE_ID}-${PARENT_ID}-01`, baggage: 'planted=1' };
  const own = propagation.createBaggage({ own: { value: '1' } });

  await consumer.deliver(shipped(planted).raw);
  await context.with(propagation.setBaggage(context.active(), own), () => consumer.deliver(shipped(planted).raw));

  expect(baggages).toStrictEqual([undefined, ['own']]);
});

it.each([null, 5, 'broken', [], {}, { traceparent: 5 }, { traceparent: 'broken' }, { baggage: 5, tracestate: {} }])(
  'should deliver an event with the traceContext %j in a new trace',
  async (traceContext) => {
    const { consumer, deadLetters } = await start();
    const { sent, raw } = shipped();

    await consumer.deliver({ ...raw, traceContext } as IntegrationEvent);

    expect(handled).toStrictEqual([sent]);
    expect(parentOf(span('OrderShippedHandler'))).toBeUndefined();
    expect(await deadLetters.readAll()).toStrictEqual([]);
  },
);

it('should deliver an event when the propagator of the application throws on its traceContext', async () => {
  const { consumer } = await start();
  // As a propagator that decodes a broken value without checking it.
  const { sent, raw } = shipped({ 'uber-trace-id': '%' });
  propagation.disable();
  propagation.setGlobalPropagator({
    inject: () => {},
    extract: (active, carrier) => {
      decodeURIComponent((carrier as Record<string, string>)['uber-trace-id']!);
      return active;
    },
    fields: () => [],
  });

  try {
    await consumer.deliver(raw);
  } finally {
    propagation.disable();
    propagation.setGlobalPropagator(propagator);
  }

  expect(handled).toStrictEqual([sent]);
});

it('should go on in the active trace with an event that has no traceContext', async () => {
  const { consumer } = await start();

  await trace.getTracer('app').startActiveSpan('replay', async (active) => {
    await consumer.deliver(shipped().raw);
    active.end();
  });

  expect(parentOf(span('OrderShippedHandler'))).toBe(idOf(span('replay')));
});

it('should mark the consumer span of an invalid payload', async () => {
  const { consumer } = await start();

  await consumer.deliver(shipped(undefined, 'bad').raw);

  expect(handled).toStrictEqual([]);
  expect(spans().map((each) => [each.name, each.status.code])).toContainEqual(['OrderShippedHandler', SpanStatusCode.ERROR]);
});

@Injectable()
class OrdersRouter {
  constructor(@Inject(QUERY_BUS) private readonly queries: IQueryBus) {}

  readonly router = trpc.router({
    get: trpc.publicProcedure.query(() => this.queries.ask(new GetOrder())),
    fail: trpc.publicProcedure.query(() => this.queries.ask(new GetOrder(true))),
  });
}

it('should name the span of a tRPC call with its procedure, and mark that of a failed one', async () => {
  @Module({
    imports: [
      TracingModule,
      LoggingModule.forRoot({ destination: { write: () => {} } }),
      ContextModule,
      CqrsModule.forRoot({ observability: false }),
      TrpcModule.forRoot({ routers: { orders: OrdersRouter }, maxBatchSize: 3, maxSubscriptions: 1, allowAnonymous: true }),
    ],
    providers: [OrdersRouter, GetOrderHandler],
  })
  class AppModule {}
  const app = await NestFactory.create(AppModule, new ExpressAdapter(), { logger: false, abortOnError: false });

  try {
    await app.listen(0, '127.0.0.1');
    const response = await fetch(`${await app.getUrl()}/trpc/orders.get,orders.fail,s3cret.path?batch=1`);
    await response.text();
  } finally {
    await app.close();
  }

  expect(spans().map(({ name }) => name).sort()).toStrictEqual(['GetOrderHandler', 'GetOrderHandler', 'orders.fail', 'orders.get']);
  expect(parentOf(span('orders.get'))).toBeUndefined();
  expect(spans().filter((each) => each.name === 'GetOrderHandler').map(parentOf).sort()).toStrictEqual(
    [idOf(span('orders.get')), idOf(span('orders.fail'))].sort(),
  );
  expect(span('orders.get').status.code).toBe(SpanStatusCode.UNSET);
  expect(span('orders.fail').status).toStrictEqual({ code: SpanStatusCode.ERROR });
  expect(span('orders.fail').attributes).toStrictEqual({ 'error.type': 'TypeError' });
});

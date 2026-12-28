import 'reflect-metadata';

import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { TLSSocket } from 'node:tls';

import {
  generateIntegrationEvent,
  type ILogger,
  type IMessageConsumer,
  type IntegrationEvent,
  type IStandardSchemaV1,
  type LogLevel,
  currentExecutionContext,
} from '@jsisques/ddd-kit/application';
import {
  InMemoryDeadLetterQueue,
  InMemoryInbox,
  InMemoryOutbox,
  InMemoryUnitOfWork,
} from '@jsisques/ddd-kit/infrastructure';
import { Injectable, Module, Scope, type DynamicModule, type Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Queue, RedisQueueBackend } from 'bullmq';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEAD_LETTER_QUEUE,
  INBOX,
  IntegrationEventHandler,
  LOGGER,
  MESSAGE_CONSUMER,
  MessagingModule,
  OUTBOX,
  type IIntegrationEventHandler,
  type IMessagingOptions,
} from './index.js';

let container: StartedRedisContainer;
let backend: IMessagingOptions['backend'];
const apps: { close(): Promise<void> }[] = [];
const queues: Queue[] = [];
const proxies: Proxy[] = [];

beforeAll(async () => {
  container = await new RedisContainer('redis:8-alpine').start();
  backend = { type: 'redis', host: container.getHost(), port: container.getMappedPort(6379) };
}, 300_000);

afterAll(async () => {
  await container?.stop();
}, 60_000);

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // Where ioredis writes the errors that nothing listens to.
  consoleError = vi.spyOn(console, 'error');
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(queues.splice(0).map((queue) => queue.close()));
  await Promise.all(proxies.splice(0).map((proxy) => proxy.close()));
  expect(consoleError).not.toHaveBeenCalled();
  consoleError.mockRestore();
});

/** TLS with a shared key, which needs no certificate. */
const psk = { ciphers: 'PSK-AES128-GCM-SHA256', maxVersion: 'TLSv1.2' } as const;
const key = Buffer.from('the key of the tests');
// Apart, because the types of `TLSSocket` do not have the callback.
const secureServer = { ...psk, isServer: true, pskCallback: () => key };

/** Between the application and Redis, to cut the connection and bring it back. */
class Proxy {
  private readonly sockets = new Set<Socket>();
  /** Those that wait for jobs: the blocking connections of the workers. */
  private readonly blocking = new Set<Socket>();
  private readonly server: Server;
  private up = false;
  /** The connections that the application opened or tried to open. */
  attempts = 0;
  private frozen = false;
  private stalled = false;
  /** The connections that it accepts at once. */
  limit = Number.POSITIVE_INFINITY;

  private constructor(private readonly secure: boolean) {
    this.server = createServer((raw) => {
      this.attempts += 1;
      raw.on('error', () => {});
      if (this.stalled) {
        this.sockets.add(raw.resume());
        return;
      }
      const socket = secure ? new TLSSocket(raw, secureServer) : raw;
      socket.on('error', () => {});
      if (!this.up || this.sockets.size >= this.limit) return void socket.destroy();
      const redis = connect(container.getMappedPort(6379), container.getHost());
      redis.on('error', () => socket.destroy());
      socket.on('close', () => redis.destroy());
      redis.on('close', () => socket.destroy());
      socket.on('data', (data) => {
        if (data.includes('bzpopmin')) this.blocking.add(socket);
        if (!this.frozen) redis.write(data);
      });
      redis.pipe(socket);
      this.sockets.add(socket);
    });
  }

  static async start({ secure = false } = {}): Promise<Proxy> {
    const proxy = new Proxy(secure);
    await new Promise<void>((resolve) => proxy.server.listen(0, '127.0.0.1', resolve));
    proxies.push(proxy);
    return proxy;
  }

  get backend() {
    return {
      type: 'redis' as const,
      host: '127.0.0.1',
      port: (this.server.address() as AddressInfo).port,
      retryStrategy: () => 100,
      ...(this.secure && { tls: { ...psk, pskCallback: () => ({ psk: key, identity: 'test' }), checkServerIdentity: () => undefined } }),
    };
  }

  restore(): this {
    this.up = true;
    return this;
  }

  /** Takes what the application sends and answers nothing, with the connections open. */
  freeze(): void {
    this.frozen = true;
  }

  /** Accepts the next connections, and never answers their TLS handshake. */
  stall(): void {
    this.stalled = true;
  }

  cut(): void {
    this.up = false;
    this.frozen = false;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }

  /** Loses the blocking connections for good, and leaves the others open. */
  cutBlocking(): void {
    expect(this.blocking.size).toBeGreaterThan(0);
    this.up = false;
    for (const socket of this.blocking) {
      socket.destroy();
      this.sockets.delete(socket);
    }
    this.blocking.clear();
  }

  async close(): Promise<void> {
    this.cut();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

class Entries implements ILogger {
  readonly all: { level: LogLevel; message: string; fields: Readonly<Record<string, unknown>> | undefined }[] = [];

  log(level: LogLevel, message: string, fields?: Readonly<Record<string, unknown>>): void {
    this.all.push({ level, message, fields });
  }

  of(message: string) {
    return this.all.filter((entry) => entry.message === message);
  }
}

const schema = <T>(parse: (value: unknown) => T): IStandardSchemaV1<unknown, T> => ({
  '~standard': {
    version: 1,
    vendor: 'test',
    validate: (value) => {
      try {
        return { value: parse(value) };
      } catch (error) {
        return { issues: [{ message: (error as Error).message }] };
      }
    },
  },
});

const orderPlaced = {
  name: 'order.placed',
  version: 1,
  payload: schema((value) => {
    const { n } = value as { n?: unknown };
    if (typeof n !== 'number') throw new Error('n must be a number');
    return { n, parsed: true };
  }),
};

/** What the handlers of a test got, and what they do. */
class Handled {
  readonly events: IntegrationEvent[] = [];
  readonly contexts: unknown[] = [];
  work: (event: IntegrationEvent) => Promise<void> = async () => {};

  get numbers(): number[] {
    return this.events.map((event) => (event.payload as { n: number }).n);
  }
}

const handlerOf = (handled: Handled): Type => {
  @IntegrationEventHandler(orderPlaced)
  class OrderPlacedHandler implements IIntegrationEventHandler<{ n: number }> {
    async handle(event: IntegrationEvent<{ n: number }>): Promise<void> {
      handled.events.push(event);
      handled.contexts.push(currentExecutionContext());
      await handled.work(event);
    }
  }
  return OrderPlacedHandler;
};

const adapters = () => {
  const unitOfWork = new InMemoryUnitOfWork();
  const outbox = new InMemoryOutbox(unitOfWork);
  return {
    outbox,
    inbox: new InMemoryInbox(),
    deadLetters: new InMemoryDeadLetterQueue(),
    logger: new Entries(),
    append: (...events: IntegrationEvent[]) =>
      unitOfWork.run(async () => {
        for (const event of events) await outbox.append(event);
      }),
  };
};

@Module({})
class AdaptersModule {
  static with({ outbox, inbox, deadLetters, logger }: ReturnType<typeof adapters>): DynamicModule {
    const providers = [
      { provide: OUTBOX, useValue: outbox },
      { provide: INBOX, useValue: inbox },
      { provide: DEAD_LETTER_QUEUE, useValue: deadLetters },
      { provide: LOGGER, useValue: logger },
    ];
    return { module: AdaptersModule, global: true, providers, exports: providers.map(({ provide }) => provide) };
  }
}

const start = async (
  options: Partial<IMessagingOptions>,
  { handlers = [], ...given }: Partial<ReturnType<typeof adapters>> & { handlers?: Type[] } = {},
) => {
  const all = { ...adapters(), ...given };
  const app = await Test.createTestingModule({
    imports: [AdaptersModule.with(all), MessagingModule.forRoot({ backend, ...options })],
    providers: handlers,
  }).compile();
  await app.init();
  apps.push(app);
  return {
    ...all,
    app,
    consumer: app.get<IMessageConsumer>(MESSAGE_CONSUMER),
    close: async () => {
      apps.splice(apps.indexOf(app), 1);
      await app.close();
    },
  };
};

let queueNumber = 0;
const queueName = () => `events-${(queueNumber += 1)}`;

/** A queue of the test, to see and to add jobs. */
const open = (name: string): Queue => {
  const queue = new Queue(name, { connection: backend });
  queues.push(queue);
  return queue;
};

const event = (n: number, payload: unknown = { n }) =>
  generateIntegrationEvent({
    name: 'order.placed',
    occurredAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)),
    payload,
    correlationId: 'correlation-1',
    tenantId: 'tenant-1',
  });

const until = (assertion: () => void | Promise<void>, timeout = 10_000) => vi.waitFor(assertion, { timeout, interval: 20 });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const gate = () => {
  let release = (): void => {};
  const closed = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { closed, release };
};

const elapsed = async (work: () => Promise<unknown>): Promise<number> => {
  const from = Date.now();
  await work();
  return Date.now() - from;
};

const jobsOf = (queue: Queue) => queue.getJobCounts('wait', 'active', 'delayed', 'failed', 'completed');
const none = { wait: 0, active: 0, delayed: 0, failed: 0, completed: 0 };

describe('MessagingModule', () => {
  it('should send the outbox of one application to the handler of another, with its context', async () => {
    const name = queueName();
    const handled = new Handled();
    await start({ consumer: { queue: name } }, { handlers: [handlerOf(handled)] });
    const producer = await start({ relay: { queues: [name], intervalMs: 20 } });
    const sent = event(1);

    await producer.append(sent);

    await until(() => expect(handled.events).toHaveLength(1));
    expect(handled.events[0]).toStrictEqual({ ...sent, payload: { n: 1, parsed: true } });
    expect(handled.contexts[0]).toStrictEqual({
      correlationId: 'correlation-1',
      causationId: null,
      userId: null,
      tenantId: 'tenant-1',
    });
    await until(async () => expect(await jobsOf(open(name))).toStrictEqual(none));
    expect(await producer.outbox.readPending()).toStrictEqual([]);
  });

  it('should send every event to every queue', async () => {
    const names = [queueName(), queueName()];
    const first = new Handled();
    const second = new Handled();
    await start({ consumer: { queue: names[0]! } }, { handlers: [handlerOf(first)] });
    await start({ consumer: { queue: names[1]! } }, { handlers: [handlerOf(second)] });
    const producer = await start({ relay: { queues: names, intervalMs: 20 } });

    await producer.append(event(1), event(2));

    await until(() => {
      expect(first.numbers).toStrictEqual([1, 2]);
      expect(second.numbers).toStrictEqual([1, 2]);
    });
  });

  it('should handle a repeated event once', async () => {
    const name = queueName();
    const handled = new Handled();
    await start({ consumer: { queue: name } }, { handlers: [handlerOf(handled)] });
    const producer = await start({ relay: { queues: [name], intervalMs: 20 } });
    const repeated = event(1);

    await producer.append(repeated, repeated, event(2));

    await until(() => expect(handled.numbers).toStrictEqual([1, 2]));
    await until(async () => expect(await jobsOf(open(name))).toStrictEqual(none));
    expect(handled.numbers).toStrictEqual([1, 2]);
  });

  it('should retry, dead letter the event as it came, and handle its replay', async () => {
    const name = queueName();
    const handled = new Handled();
    handled.work = () => Promise.reject(new Error('failed'));
    const { consumer, deadLetters } = await start(
      { consumer: { queue: name, retry: { maxAttempts: 2, baseDelayMs: 1, maxDelayMs: 1 } } },
      { handlers: [handlerOf(handled)] },
    );
    const sent = event(1);

    await open(name).add(sent.name, sent);

    await until(async () => expect(await deadLetters.readAll()).toHaveLength(1));
    const [entry] = await deadLetters.readAll();
    expect(entry).toMatchObject({ event: sent, attempts: 2, lastError: new Error('failed') });
    expect(entry?.event.payload).toStrictEqual({ n: 1 });
    expect(handled.events).toHaveLength(2);
    await until(async () => expect((await jobsOf(open(name))).active).toBe(0));

    handled.work = async () => {};
    await consumer.deliver(entry!.event);
    await deadLetters.remove(entry!.id);

    expect(handled.events).toHaveLength(3);
    expect(handled.events[2]).toStrictEqual({ ...sent, payload: { n: 1, parsed: true } });
    expect(await deadLetters.readAll()).toStrictEqual([]);
  });

  it('should dead letter an invalid payload and an unknown version', async () => {
    const name = queueName();
    const handled = new Handled();
    const { deadLetters } = await start(
      { consumer: { queue: name, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 } } },
      { handlers: [handlerOf(handled)] },
    );

    await open(name).add('order.placed', event(1, { n: 'one' }));
    await open(name).add('order.placed', { ...event(2), version: 2 });

    await until(async () => expect(await deadLetters.readAll()).toHaveLength(2));
    const errors = (await deadLetters.readAll()).map(({ lastError }) => (lastError as Error).message);
    expect(errors[0]).toContain('n must be a number');
    expect(errors[1]).toContain('no contract registered');
    expect(handled.events).toStrictEqual([]);
  });

  it('should reject a replay that no handler takes, without claiming it', async () => {
    const { consumer, inbox } = await start({});
    const replayed = event(1);

    await expect(consumer.deliver(replayed)).rejects.toThrow('MessagingModule: no handler takes the event "order.placed"');

    expect(await inbox.claim(replayed.eventId)).toMatchObject({ status: 'claimed' });
  });

  it('should skip an event that no handler takes, without claiming it', async () => {
    const name = queueName();
    const all = adapters();
    const claim = vi.spyOn(all.inbox, 'claim');
    await start({ consumer: { queue: name } }, { ...all, handlers: [handlerOf(new Handled())] });

    await open(name).add('order.shipped', { ...event(1), name: 'order.shipped' }, { removeOnComplete: true });

    await until(async () => expect(await jobsOf(open(name))).toStrictEqual(none));
    expect(claim).not.toHaveBeenCalled();
    expect(await all.deadLetters.readAll()).toStrictEqual([]);
  });

  it.each([
    ['nothing', null],
    ['no event id', { ...event(1), eventId: undefined }],
    ['an empty name', { ...event(1), name: '' }],
    ['a version that is not a number', { ...event(1), version: '1' }],
    ['a date that is not one', { ...event(1), occurredAt: 'yesterday' }],
    ['no correlation id', { ...event(1), correlationId: undefined }],
    ['no causation id', { ...event(1), causationId: undefined }],
    ['a tenant id that is not a text', { ...event(1), tenantId: 1 }],
  ])('should keep a broken envelope with the failed jobs: %s', async (_name, data) => {
    const name = queueName();
    const handled = new Handled();
    const { logger, deadLetters } = await start({ consumer: { queue: name } }, { handlers: [handlerOf(handled)] });

    await open(name).add('order.placed', data, { attempts: 5 });

    await until(async () => expect(await jobsOf(open(name))).toStrictEqual({ ...none, failed: 1 }));
    expect((await open(name).getFailed())[0]?.attemptsMade).toBe(1);
    expect(logger.of('Broken integration event')).toMatchObject([{ level: 'error', fields: { queue: name } }]);
    expect(handled.events).toStrictEqual([]);
    expect(await deadLetters.readAll()).toStrictEqual([]);
  });

  it('should deliver a job again when the dead letter cannot be recorded', async () => {
    const name = queueName();
    const handled = new Handled();
    handled.work = () => Promise.reject(new Error('failed'));
    const { deadLetters, logger } = await start(
      { consumer: { queue: name, retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1 } } },
      { handlers: [handlerOf(handled)] },
    );
    vi.spyOn(deadLetters, 'record').mockRejectedValueOnce(new Error('no database'));
    const producer = await start({ relay: { queues: [name], intervalMs: 20 } });

    await producer.append(event(1));

    // With the options of the publisher: kept for later, however many attempts it takes.
    await until(async () => expect((await jobsOf(open(name))).delayed).toBe(1));
    const [job] = await open(name).getDelayed();
    expect(job?.attemptsMade).toBe(1);
    expect(job?.opts).toMatchObject({ attempts: 1_000_000_000, backoff: { type: 'fixed', delay: 5_000 } });
    expect(logger.of('Integration event will be delivered again')).toMatchObject([{ level: 'warn' }]);

    handled.work = async () => {};
    await until(() => expect(handled.events).toHaveLength(2), 15_000);
    await until(async () => expect(await jobsOf(open(name))).toStrictEqual(none));
    expect(await deadLetters.readAll()).toStrictEqual([]);
  }, 30_000);

  it('should log a relay that fails, and try again', async () => {
    const name = queueName();
    const all = adapters();
    vi.spyOn(all.outbox, 'claimPending').mockRejectedValueOnce(new Error('no database'));
    await all.append(event(1));

    await start({ relay: { queues: [name], intervalMs: 20 } }, all);

    await until(async () => expect((await jobsOf(open(name))).wait).toBe(1));
    expect(all.logger.of('Outbox relay failed')).toMatchObject([{ level: 'warn' }]);
  });

  it('should wait for a running handler before it closes, and finish its job', async () => {
    const name = queueName();
    const handled = new Handled();
    const running = gate();
    handled.work = () => running.closed;
    const { close } = await start({ consumer: { queue: name } }, { handlers: [handlerOf(handled)] });
    await open(name).add('order.placed', event(1));
    await until(() => expect(handled.events).toHaveLength(1));
    let closed = false;

    const closing = close().then(() => (closed = true));
    await sleep(300);
    expect(closed).toBe(false);
    running.release();
    await closing;

    expect(await jobsOf(open(name))).toStrictEqual({ ...none, completed: 1 });
  });

  it('should handle a job whose notice arrives before the close has disconnected the worker', async () => {
    const name = queueName();
    const handled = new Handled();
    const { close } = await start({ consumer: { queue: name } }, { handlers: [handlerOf(handled)] });
    await sleep(100);
    // Through the sockets, which of the two comes first is a matter of luck.
    const disconnect = vi.spyOn(RedisQueueBackend.prototype, 'disconnectBlocking').mockImplementationOnce(async function (this: RedisQueueBackend, wait) {
      await open(name).add('order.placed', event(1));
      await sleep(200);
      return this.disconnectBlocking(wait);
    });

    await close();

    expect(disconnect).toHaveBeenCalledTimes(2);
    disconnect.mockRestore();
    // Dropped, the job would wait until another worker looks for jobs on its own.
    expect(handled.numbers).toStrictEqual([1]);
    expect(await jobsOf(open(name))).toStrictEqual({ ...none, completed: 1 });
  });

  it('should stop a long relay when it closes, and leave the rest pending', async () => {
    const name = queueName();
    const all = adapters();
    const markSent = all.outbox.markSent.bind(all.outbox);
    vi.spyOn(all.outbox, 'markSent').mockImplementation(async (id) => {
      await sleep(10);
      await markSent(id);
    });
    await all.append(...Array.from({ length: 1_000 }, (_, n) => event(n)));
    const { close } = await start({ relay: { queues: [name], intervalMs: 20 } }, all);
    await until(async () => expect((await jobsOf(open(name))).wait).toBeGreaterThan(5));

    expect(await elapsed(close)).toBeLessThan(2_000);

    const pending = await all.outbox.readPending();
    expect(pending.length).toBeGreaterThan(0);
    // The one in progress was waited for: each entry is sent or pending, not both.
    expect(pending.length + (await jobsOf(open(name))).wait!).toBe(1_000);
    expect(all.logger.of('Outbox relay failed')).toStrictEqual([]);
  });

  it('should run neither side without options', async () => {
    const all = adapters();
    await all.append(event(1));
    const { close } = await start({}, all);

    await close();

    expect(await all.outbox.readPending()).toHaveLength(1);
  });
});

describe('MessagingModule without Redis', () => {
  const errors = (logger: Entries) => logger.of('Redis error');

  it('should start, keep the entries, send them once Redis is there, and log the outage once', async () => {
    const proxy = await Proxy.start();
    const name = queueName();
    const handled = new Handled();
    const consumer = await start({ backend: proxy.backend, consumer: { queue: name } }, { handlers: [handlerOf(handled)] });
    const producer = await start({ backend: proxy.backend, relay: { queues: [name], intervalMs: 20 } });
    await producer.append(event(1));

    await sleep(600);

    expect(await producer.outbox.readPending()).toHaveLength(1);
    expect(errors(consumer.logger)).toMatchObject([{ level: 'warn', fields: { queue: name } }]);
    expect(errors(producer.logger)).toMatchObject([{ level: 'warn', fields: { queue: name } }]);

    proxy.restore();

    await until(() => expect(handled.numbers).toStrictEqual([1]));
    await until(async () => expect(await producer.outbox.readPending()).toStrictEqual([]));
  });

  it('should close in bounded time when it never connected', async () => {
    const proxy = await Proxy.start();
    const all = adapters();
    await all.append(event(1));
    const { close } = await start(
      { backend: proxy.backend, relay: { queues: ['a', 'b'] }, consumer: { queue: 'a' } },
      { ...all, handlers: [handlerOf(new Handled())] },
    );
    await sleep(300);

    expect(await elapsed(close)).toBeLessThan(2_000);

    expect(await all.outbox.readPending()).toHaveLength(1);
    expect(all.logger.of('Outbox relay failed')).toStrictEqual([]);
  });

  it('should close in bounded time when only one connection of the worker is accepted', async () => {
    const proxy = (await Proxy.start()).restore();
    proxy.limit = 1;
    const { close } = await start({ backend: proxy.backend, consumer: { queue: queueName() } });
    await sleep(500);

    expect(await elapsed(close)).toBeLessThan(2_000);
  });

  it('should take no job when only one connection of the worker is accepted, and leave none active when it closes', async () => {
    const proxy = (await Proxy.start()).restore();
    proxy.limit = 1;
    const name = queueName();
    const handled = new Handled();
    const running = gate();
    handled.work = () => running.closed;
    await open(name).add('order.placed', event(1));
    const { close } = await start({ backend: proxy.backend, consumer: { queue: name } }, { handlers: [handlerOf(handled)] });
    await sleep(500);

    const closing = elapsed(close);
    running.release();

    expect(await closing).toBeLessThan(2_000);
    expect(handled.numbers).toStrictEqual([]);
    expect(await jobsOf(open(name))).toStrictEqual({ ...none, wait: 1 });
  });

  it('should recover from a lost connection, and send what was appended meanwhile', async () => {
    const proxy = (await Proxy.start()).restore();
    const name = queueName();
    const handled = new Handled();
    const consumer = await start({ backend: proxy.backend, consumer: { queue: name } }, { handlers: [handlerOf(handled)] });
    const producer = await start({ backend: proxy.backend, relay: { queues: [name], intervalMs: 20 } });
    await producer.append(event(1));
    await until(() => expect(handled.numbers).toStrictEqual([1]));

    proxy.cut();
    await producer.append(event(2));
    await sleep(500);
    expect(await producer.outbox.readPending()).toHaveLength(1);
    expect(errors(consumer.logger)).toHaveLength(1);
    proxy.restore();

    await until(() => expect(handled.numbers).toStrictEqual([1, 2]), 15_000);
    await until(async () => expect(await producer.outbox.readPending()).toStrictEqual([]));
  }, 30_000);

  it('should close in bounded time when the connection is lost', async () => {
    const proxy = (await Proxy.start()).restore();
    const name = queueName();
    const handled = new Handled();
    const all = adapters();
    const { close } = await start(
      { backend: proxy.backend, relay: { queues: [name], intervalMs: 20 }, consumer: { queue: name } },
      { ...all, handlers: [handlerOf(handled)] },
    );
    await all.append(event(1));
    await until(() => expect(handled.numbers).toStrictEqual([1]));

    proxy.cut();
    await all.append(event(2));
    await sleep(500);

    expect(await elapsed(close)).toBeLessThan(2_000);
    expect(await all.outbox.readPending()).toHaveLength(1);
  });

  it.each(['long before', 'before', 'during'])('should close when a publication was sent and the connection is lost %s the close', async (when) => {
    const proxy = (await Proxy.start()).restore();
    const name = queueName();
    const all = adapters();
    const { close } = await start({ backend: proxy.backend, relay: { queues: [name], intervalMs: 20 } }, all);
    await all.append(event(1));
    await until(async () => expect((await jobsOf(open(name))).wait).toBe(1));

    // Sent and never answered: ioredis keeps such a command until Redis is back.
    proxy.freeze();
    await all.append(event(2));
    await sleep(200);
    if (when !== 'during') proxy.cut();
    // After an attempt to reconnect, ioredis no longer rejects that command when it disconnects.
    if (when === 'long before') await sleep(500);
    const closing = close();
    await sleep(100);
    proxy.cut();

    expect(await elapsed(() => closing)).toBeLessThan(2_000);
    expect(await all.outbox.claimPending({ claimant: 'other', limit: 1, leaseMs: 1_000 })).toHaveLength(1);
    expect(await all.outbox.readPending()).toHaveLength(1);
    expect(all.logger.of('Outbox relay failed')).toStrictEqual([]);
  });

  it('should close when one queue rejected a publication and another never answered it', async () => {
    const [failing, silent] = [queueName(), queueName()];
    const add = vi.spyOn(Queue.prototype, 'add').mockImplementation(function (this: Queue) {
      return this.name === failing ? Promise.reject(new Error('failed')) : new Promise(() => {});
    });
    const all = adapters();
    await all.append(event(1));
    const { close } = await start({ relay: { queues: [failing, silent], intervalMs: 20 } }, all);
    await until(() => expect(add).toHaveBeenCalledTimes(4));

    expect(await elapsed(close)).toBeLessThan(2_000);

    add.mockRestore();
    expect(await all.outbox.readPending()).toHaveLength(1);
  });

  it.each(['before', 'during'])('should wait for a running handler when the connection is lost %s the close', async (when) => {
    const proxy = (await Proxy.start()).restore();
    const name = queueName();
    const handled = new Handled();
    const running = gate();
    handled.work = () => running.closed;
    const { close } = await start({ backend: proxy.backend, consumer: { queue: name } }, { handlers: [handlerOf(handled)] });
    await open(name).add('order.placed', event(1));
    await until(() => expect(handled.events).toHaveLength(1));
    let closed = false;

    if (when === 'before') proxy.cut();
    const closing = close().then(() => (closed = true));
    await sleep(200);
    proxy.cut();
    await sleep(300);
    expect(closed).toBe(false);
    running.release();

    expect(await elapsed(() => closing)).toBeLessThan(2_000);
  });

  // The first one is after an attempt to reconnect, when ioredis no longer rejects the wait for jobs.
  // The second one, after BullMQ gives up that wait and reconnects on its own.
  it.each([350, 7_000])('should close in bounded time when only the blocking connection is lost, %s ms before', async (ms) => {
    const proxy = (await Proxy.start()).restore();
    const { close } = await start({ backend: proxy.backend, consumer: { queue: queueName() } });
    await sleep(500);

    proxy.cutBlocking();
    await sleep(ms);

    expect(await elapsed(close)).toBeLessThan(2_000);

    const { attempts } = proxy;
    await sleep(300);
    expect(proxy.attempts).toBe(attempts);
  }, 20_000);

  // With room for another job, the worker waits for one while the handler runs. After 6 s, BullMQ gives up that wait on its own.
  it.each([
    [1, 300],
    [2, 300],
    [2, 7_000],
  ])('should finish the running job, and take no other, with concurrency %s, when only the blocking connection is lost, %s ms before it ends', async (concurrency, ms) => {
    const proxy = (await Proxy.start()).restore();
    const name = queueName();
    const handled = new Handled();
    const running = gate();
    handled.work = () => running.closed;
    const { close } = await start(
      { backend: proxy.backend, consumer: { queue: name, concurrency } },
      { handlers: [handlerOf(handled)] },
    );
    // Idle first, so that it has used its blocking connection.
    await sleep(100);
    await open(name).add('order.placed', event(1));
    await until(() => expect(handled.events).toHaveLength(1));
    await sleep(100);
    let closed = false;

    proxy.cutBlocking();
    await sleep(350);
    const closing = close().then(() => (closed = true));
    await open(name).add('order.placed', event(2));
    await sleep(ms);
    expect(closed).toBe(false);
    running.release();

    expect(await elapsed(() => closing)).toBeLessThan(2_000);
    expect(await jobsOf(open(name))).toStrictEqual({ ...none, wait: 1, completed: 1 });
    expect(handled.events).toHaveLength(1);
  }, 20_000);

  it.each([
    ['the blocking connection', (proxy: Proxy) => proxy.cutBlocking(), { ...none, completed: 1 }],
    // Without the main one, nothing can record the job.
    ['both connections', (proxy: Proxy) => proxy.cut(), { ...none, active: 1 }],
  ])('should wait for the running handler when it closes with %s of the worker in a TLS handshake', async (_, cut, jobs) => {
    const proxy = (await Proxy.start({ secure: true })).restore();
    const name = queueName();
    const handled = new Handled();
    const running = gate();
    handled.work = () => running.closed;
    const { close } = await start({ backend: proxy.backend, consumer: { queue: name } }, { handlers: [handlerOf(handled)] });
    // Idle first, so that it has used its blocking connection.
    await sleep(100);
    await open(name).add('order.placed', event(1));
    await until(() => expect(handled.events).toHaveLength(1));
    let closed = false;

    const { attempts } = proxy;
    proxy.stall();
    cut(proxy);
    await until(() => expect(proxy.attempts).toBeGreaterThan(attempts));
    await sleep(100);
    const closing = close().then(() => (closed = true));
    await sleep(500);
    expect(closed).toBe(false);
    running.release();

    expect(await elapsed(() => closing)).toBeLessThan(2_000);
    expect(await jobsOf(open(name))).toStrictEqual(jobs);
  });

  it('should finish a job that the worker had already asked for when only the blocking connection is lost', async () => {
    const proxy = (await Proxy.start()).restore();
    const name = queueName();
    const handled = new Handled();
    const running = gate();
    handled.work = () => running.closed;
    const { close } = await start(
      { backend: proxy.backend, consumer: { queue: name, concurrency: 2 } },
      { handlers: [handlerOf(handled)] },
    );
    await open(name).add('order.placed', event(1));
    await until(() => expect(handled.events).toHaveLength(1));
    await sleep(100);
    proxy.cutBlocking();
    await sleep(350);
    await open(name).add('order.placed', event(2));

    // BullMQ asks for the second job as it records the first, and the close starts before Redis answers.
    running.release();
    await new Promise((resolve) => setImmediate(resolve));

    expect(await elapsed(close)).toBeLessThan(2_000);
    expect(handled.numbers).toStrictEqual([1, 2]);
    expect(await jobsOf(open(name))).toStrictEqual({ ...none, completed: 2 });
  });
});

describe('MessagingModule wiring', () => {
  const options = () => ({ backend });

  it.each([
    ['no queues', { relay: { queues: [] } }, /relay.queues/],
    ['an interval of 0', { relay: { queues: ['a'], intervalMs: 0 } }, /relay.intervalMs/],
    ['an interval that is not a number', { relay: { queues: ['a'], intervalMs: Number.NaN } }, /relay.intervalMs/],
    ['an endless interval', { relay: { queues: ['a'], intervalMs: Number.POSITIVE_INFINITY } }, /relay.intervalMs/],
    ['an invalid retry', { consumer: { queue: 'a', retry: { maxAttempts: 0, baseDelayMs: 1, maxDelayMs: 1 } } }, /maxAttempts/],
    ['a client as the connection', { backend: { duplicate: () => {} } }, /not a client/],
    ['an unknown technology', { backend: { type: 'kafka' } }, /backend.type must be "redis"/],
    ['no technology', { backend: undefined }, /backend.type must be "redis"/],
  ])('should reject %s', (_name, invalid, message) => {
    expect(() => MessagingModule.forRoot({ ...options(), ...invalid } as unknown as IMessagingOptions)).toThrow(message);
  });

  it('should not start with a queue name that BullMQ rejects', async () => {
    await expect(start({ relay: { queues: ['orders:events'] } })).rejects.toThrow('Queue name cannot contain :');
  });

  it('should reject two handlers of one event name', async () => {
    await expect(
      start({ consumer: { queue: queueName() } }, { handlers: [handlerOf(new Handled()), handlerOf(new Handled())] }),
    ).rejects.toThrow('a handler is already registered for event name "order.placed"');
  });

  it('should reject a handler that is not a singleton', async () => {
    @Injectable({ scope: Scope.TRANSIENT })
    @IntegrationEventHandler(orderPlaced)
    class TransientHandler implements IIntegrationEventHandler {
      async handle(): Promise<void> {}
    }

    await expect(start({}, { handlers: [TransientHandler] })).rejects.toThrow(
      'TransientHandler cannot be an integration event handler: it is transient. Handlers must be singletons.',
    );
  });

  it('should not start without the adapters', async () => {
    const app = Test.createTestingModule({ imports: [MessagingModule.forRoot(options())] });

    await expect(app.compile()).rejects.toThrow(/can't resolve dependencies/);
  });
});

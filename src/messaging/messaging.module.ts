import { setTimeout as sleep } from 'node:timers/promises';

import type {
  IDeadLetterQueue,
  IEventContract,
  IInbox,
  ILogger,
  IMessagePublisher,
  IntegrationEvent,
  IOutbox,
} from '@jsisques/ddd-kit/application';
import { EventNameRegistry } from '@jsisques/ddd-kit/application';
import {
  ConsoleLogger,
  InMemoryMessageConsumer,
  JsonMessageSerializer,
  OutboxRelay,
  RetryPolicy,
} from '@jsisques/ddd-kit/infrastructure';
import {
  Inject,
  Module,
  type DynamicModule,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, ModuleRef } from '@nestjs/core';
import { ConnectionClosedError, Queue, UnrecoverableError, Worker, type IRedisClient as RedisClient, type Job } from 'bullmq';

import { LOGGER } from '../logging/logger.token.js';
import { DEAD_LETTER_QUEUE, INBOX, OUTBOX } from '../shared/messaging-tokens.js';
import { assertSingleton } from '../shared/assert-singleton.js';
import { findProvider } from '../shared/find-provider.js';
import { runInSpan } from '../shared/tracing.js';
import { IntegrationEventConsumer } from './integration-event-consumer.js';
import { INTEGRATION_EVENTS_HANDLED, type IIntegrationEventHandler } from './integration-event-handler.decorator.js';
import { OPTIONS, type IMessagingOptions } from './options.js';
import { toEvent } from './to-event.js';
import { MESSAGE_CONSUMER } from './tokens.js';
import { watch } from './watch.js';

const RETRY = { maxAttempts: 3, baseDelayMs: 100, maxDelayMs: 10_000 };

// A job is delivered again for as long as `deliver` rejects: a billion attempts, 5 s apart. Failed ones are kept.
const JOB = { attempts: 1_000_000_000, backoff: { type: 'fixed', delay: 5_000 }, removeOnComplete: true };

/**
 * Resolves once the client is not connected. BullMQ and ioredis keep what they are doing until Redis
 * is back, for which a shutdown must not wait.
 */
const lost = (client: RedisClient): Promise<void> =>
  new Promise((resolve) => {
    if (client.status === 'ready') client.once('close', () => resolve());
    else resolve();
  });

const toLogger = (moduleRef: ModuleRef): ILogger => findProvider<ILogger>(moduleRef, LOGGER) ?? new ConsoleLogger();

interface IOpenQueue {
  readonly queue: Queue;
  readonly client: () => RedisClient | undefined;
}

interface IOpenWorker {
  readonly worker: Worker;
  readonly client: () => RedisClient | undefined;
  readonly blockingClient: () => RedisClient | undefined;
}

/**
 * Sends the outbox to the queues of the subscribers and handles the events of one queue, over BullMQ,
 * while the application runs. Import `forRoot` once, in the root module, and call
 * `app.enableShutdownHooks()`.
 */
@Module({})
export class MessagingModule implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly queues: IOpenQueue[] = [];
  private readonly jobs = new Set<Promise<void>>();
  private readonly stop = new AbortController();
  private worker: IOpenWorker | undefined;
  private relaying: Promise<void> | undefined;
  /** Rejects the publication in progress. */
  private abandon: ((reason: Error) => void) | undefined;
  /** Rejects the wait of the worker for new jobs. */
  private stopWaiting: ((reason: Error) => void) | undefined;

  constructor(
    @Inject(OPTIONS) private readonly options: IMessagingOptions,
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(MESSAGE_CONSUMER) private readonly consumer: IntegrationEventConsumer,
    @Inject(OUTBOX) private readonly outbox: IOutbox,
    @Inject(DEAD_LETTER_QUEUE) private readonly deadLetters: IDeadLetterQueue,
  ) {}

  static forRoot(options: IMessagingOptions): DynamicModule {
    const { connection, relay, consumer } = options;
    // A client of the application could not be closed here when Redis is down.
    if ('duplicate' in connection) {
      throw new TypeError('MessagingModule: connection must be the options of a Redis connection, not a client');
    }
    if (relay && relay.queues.length === 0) {
      throw new TypeError('MessagingModule: relay.queues must name at least one queue');
    }
    if (relay?.intervalMs !== undefined && !(Number.isFinite(relay.intervalMs) && relay.intervalMs > 0)) {
      throw new TypeError('MessagingModule: relay.intervalMs must be a finite number > 0');
    }
    const retry = new RetryPolicy(consumer?.retry ?? RETRY);

    return {
      module: MessagingModule,
      global: true,
      imports: [DiscoveryModule],
      providers: [
        { provide: OPTIONS, useValue: options },
        {
          provide: MESSAGE_CONSUMER,
          useFactory: (inbox: IInbox, deadLetters: IDeadLetterQueue, moduleRef: ModuleRef) =>
            new IntegrationEventConsumer(new InMemoryMessageConsumer(), inbox, retry, deadLetters, {
              onReleaseError: (error, eventId) =>
                toLogger(moduleRef).log('warn', 'Inbox claim could not be released', { eventId, error }),
            }),
          inject: [INBOX, DEAD_LETTER_QUEUE, ModuleRef],
        },
      ],
      exports: [MESSAGE_CONSUMER],
    };
  }

  onModuleInit(): void {
    const registry = new EventNameRegistry();
    const serializer = new JsonMessageSerializer(registry);
    const registered = new Set<object>();

    for (const wrapper of this.discovery.getProviders()) {
      const instance = wrapper.instance as IIntegrationEventHandler | null | undefined;
      if (typeof instance !== 'object' || instance === null || registered.has(instance)) continue;
      const type: unknown = instance.constructor;
      if (typeof type !== 'function') continue;
      const contracts = Reflect.getMetadata(INTEGRATION_EVENTS_HANDLED, type) as IEventContract[] | undefined;
      if (!contracts) continue;

      assertSingleton(wrapper, type.name, 'an integration event handler', 'Handlers must be singletons.');
      registered.add(instance);
      for (const contract of contracts) registry.register(contract);
      // The raw event has the trace that the span continues; the handler gets it without.
      const handle = (event: IntegrationEvent) =>
        runInSpan(type.name, () => instance.handle(serializer.deserialize(event.name, serializer.serialize(event))), event);
      for (const name of new Set(contracts.map((contract) => contract.name))) this.consumer.register(name, handle);
    }
  }

  onApplicationBootstrap(): void {
    const { relay, consumer } = this.options;
    // First of all, so an invalid name stops the start before anything runs.
    for (const name of relay?.queues ?? []) {
      const queue = new Queue(name, { connection: this.options.connection, defaultJobOptions: JOB });
      this.queues.push({ queue, client: watch(queue, queue.getBackend().client, toLogger(this.moduleRef)) });
    }
    if (consumer) this.consume(consumer);
    if (relay) this.relaying = this.relay(relay.intervalMs);
  }

  // Not later: the database closes on application shutdown, and both sides still use it here.
  async onModuleDestroy(): Promise<void> {
    this.stop.abort();
    // A queue that never connected holds its publication for ever. Closing it rejects it.
    await Promise.all(this.queues.filter(({ client }) => !client()).map(({ queue }) => queue.close()));
    const connected = this.queues.flatMap(({ client }) => client() ?? []);
    await Promise.all([Promise.race([this.relaying, ...connected.map(lost)]), this.closeWorker()]);
    await Promise.all(this.queues.map((open) => this.closeQueue(open)));
    // ioredis may never settle what it was sending. The relay still frees its entries, before the database closes.
    this.abandon?.(new Error('MessagingModule is closing'));
    await this.relaying;
  }

  private consume({ queue, concurrency = 1 }: NonNullable<IMessagingOptions['consumer']>): void {
    const worker = new Worker(
      queue,
      (job) => {
        const running = this.process(job);
        this.jobs.add(running);
        return running.finally(() => this.jobs.delete(running));
      },
      // BullMQ would take the first job with the main connection alone, and `closeWorker` could not finish it.
      { connection: this.options.connection, concurrency, autorun: false },
    );
    const backend = worker.getBackend();
    const waitForJob = backend.waitForJob.bind(backend);
    backend.waitForJob = (timeout) =>
      new Promise((resolve, reject) => {
        this.stopWaiting = reject;
        waitForJob(timeout).then(resolve, reject);
      });
    let blocking: RedisClient | undefined;
    void (backend.blockingClient as Promise<RedisClient> | undefined)?.then(
      (client) => (blocking = client),
      () => {},
    );
    this.worker = { worker, client: watch(worker, backend.client, toLogger(this.moduleRef)), blockingClient: () => blocking };
    void worker.waitUntilReady().then(
      () => worker.run().catch((error: Error) => worker.emit('error', error)),
      // Already emitted as an error.
      () => {},
    );
  }

  private async process(job: Job): Promise<void> {
    const event = toEvent(job.data);
    if (!event) {
      toLogger(this.moduleRef).log('error', 'Broken integration event', { queue: job.queueName, jobId: job.id });
      throw new UnrecoverableError('Broken integration event');
    }
    // Before the pipeline, so the inbox does not keep the events of others.
    if (!this.consumer.handles(event.name)) return;
    try {
      await this.consumer.deliver(event);
    } catch (error) {
      toLogger(this.moduleRef).log('warn', 'Integration event will be delivered again', {
        eventId: event.eventId,
        name: event.name,
        error,
      });
      throw error;
    }
  }

  private async relay(intervalMs = 1000): Promise<void> {
    const logger = toLogger(this.moduleRef);
    const { signal } = this.stop;
    const publisher: IMessagePublisher = {
      publish: async (event) => {
        // Ends a long backlog: `relay()` goes on until nothing is pending.
        if (signal.aborted) throw new Error('MessagingModule is closing');
        const sent = Promise.all(this.queues.map(({ queue }) => queue.add(event.name, event)));
        await new Promise((resolve, reject) => {
          this.abandon = reject;
          sent.then(resolve, reject);
        });
      },
    };
    const retry = new RetryPolicy({ ...RETRY, shouldRetry: () => !signal.aborted });
    const relay = new OutboxRelay(this.outbox, publisher, this.deadLetters, retry);

    while (!signal.aborted) {
      try {
        await relay.relay();
      } catch (error) {
        if (!signal.aborted) logger.log('warn', 'Outbox relay failed', { error });
      }
      // Rejects when the shutdown aborts it.
      await sleep(intervalMs, undefined, { signal }).catch(() => {});
    }
  }

  /** Waits for the running jobs. BullMQ also waits for Redis, which is not done when it is down. */
  private async closeWorker(): Promise<void> {
    if (!this.worker) return;
    const { worker, client, blockingClient } = this.worker;
    const connected = client();
    const blocking = blockingClient();
    // It takes no jobs without both, and `close` would wait for the one that is missing.
    if (!connected || !blocking) {
      await Promise.allSettled(this.jobs);
      await worker.close(true);
      return;
    }

    // In a TLS handshake the disconnection emits an error before its end. BullMQ rejects with it, and
    // `close` would skip the running jobs. The second call waits for the end.
    const backend = worker.getBackend();
    const disconnect = backend.disconnectBlocking.bind(backend);
    backend.disconnectBlocking = (wait) => disconnect(wait).catch(() => disconnect(wait));

    const closed = worker.close();
    // ioredis may never settle it once the blocking connection was lost, and `close` waits for it.
    // Not before the connection ends: Redis may be giving the notice of a job, which would be lost.
    const stop = () => this.stopWaiting?.(new ConnectionClosedError());
    if (blocking.status === 'end') stop();
    else blocking.once('end', stop);
    // BullMQ would open it again on its own, and `close` would wait for it.
    blocking.connect = () => Promise.reject(new ConnectionClosedError());
    await Promise.race([closed, lost(connected).then(() => Promise.allSettled(this.jobs))]);
    // Stops the attempts to reconnect.
    if (connected.status !== 'ready') {
      connected.disconnect();
      blocking.disconnect();
    }
  }

  private async closeQueue({ queue, client }: IOpenQueue): Promise<void> {
    const connected = client();
    // Without a connection, `close` would wait for one.
    if (connected && connected.status !== 'ready') connected.disconnect();
    else await queue.close();
  }
}

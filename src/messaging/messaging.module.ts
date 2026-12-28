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

import { LOGGER } from '../logging/logger.token.js';
import { DEAD_LETTER_QUEUE, INBOX, OUTBOX } from '../shared/messaging-tokens.js';
import { assertSingleton } from '../shared/assert-singleton.js';
import { findProvider } from '../shared/find-provider.js';
import { runInSpan } from '../shared/tracing.js';
import { BrokenMessageError, type IMessageDelivery, type IMessagingBackend } from './backend.js';
import { IntegrationEventConsumer } from './integration-event-consumer.js';
import { INTEGRATION_EVENTS_HANDLED, type IIntegrationEventHandler } from './integration-event-handler.decorator.js';
import { assertBackend, OPTIONS, type IMessagingOptions } from './options.js';
import { toEvent } from './to-event.js';
import { BACKEND, MESSAGE_CONSUMER } from './tokens.js';

const RETRY = { maxAttempts: 3, baseDelayMs: 100, maxDelayMs: 10_000 };

/** Finds the logger when it writes, because the module that provides it may start later. */
const toLogger = (moduleRef: ModuleRef): ILogger => ({
  log: (level, message, fields) => (findProvider<ILogger>(moduleRef, LOGGER) ?? new ConsoleLogger()).log(level, message, fields),
});

/**
 * Sends the outbox to the queues of the subscribers and handles the events of one queue, with the backend
 * that the application chooses, while it runs. Import `forRoot` once, in the root module, and call
 * `app.enableShutdownHooks()`.
 */
@Module({})
export class MessagingModule implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly stop = new AbortController();
  private relaying: Promise<void> | undefined;

  constructor(
    @Inject(OPTIONS) private readonly options: IMessagingOptions,
    @Inject(BACKEND) private readonly backend: IMessagingBackend,
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(MESSAGE_CONSUMER) private readonly consumer: IntegrationEventConsumer,
    @Inject(OUTBOX) private readonly outbox: IOutbox,
    @Inject(DEAD_LETTER_QUEUE) private readonly deadLetters: IDeadLetterQueue,
  ) {}

  static forRoot(options: IMessagingOptions): DynamicModule {
    const { backend, relay, consumer } = options;
    assertBackend(backend);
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
          provide: BACKEND,
          useFactory: async (moduleRef: ModuleRef): Promise<IMessagingBackend> => {
            // Only here: an application needs only the libraries of the backend that it chooses.
            const { RedisMessagingBackend } = await import('./bullmq/redis-backend.js');
            return new RedisMessagingBackend(backend, toLogger(moduleRef));
          },
          inject: [ModuleRef],
        },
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
    const senders = relay?.queues.map((queue) => this.backend.open(queue)) ?? [];
    if (consumer) this.backend.consume(consumer.queue, consumer.concurrency ?? 1, (delivery) => this.handle(consumer.queue, delivery));
    if (relay) this.relaying = this.relay(senders, relay.intervalMs);
  }

  // Not later: the database closes on application shutdown, and both sides still use it here.
  async onModuleDestroy(): Promise<void> {
    // From here on the relay sends nothing, which the backend asks for.
    this.stop.abort();
    await this.backend.close();
    // It still frees its entries, before the database closes.
    await this.relaying;
  }

  private async handle(queue: string, { id, data }: IMessageDelivery): Promise<void> {
    const event = toEvent(data);
    if (!event) {
      toLogger(this.moduleRef).log('error', 'Broken integration event', { queue, jobId: id });
      throw new BrokenMessageError('Broken integration event');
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

  private async relay(senders: readonly ((event: IntegrationEvent) => Promise<void>)[], intervalMs = 1000): Promise<void> {
    const logger = toLogger(this.moduleRef);
    const { signal } = this.stop;
    const publisher: IMessagePublisher = {
      publish: async (event) => {
        // Ends a long backlog: `relay()` goes on until nothing is pending.
        if (signal.aborted) throw new Error('MessagingModule is closing');
        await Promise.all(senders.map((send) => send(event)));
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
}

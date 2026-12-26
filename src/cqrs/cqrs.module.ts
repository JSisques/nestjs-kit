import type { Command, IBusMiddleware, IEventHandler, ILogger, IMetrics, Query } from '@jsisques/ddd-kit/application';
import type { DomainEvent } from '@jsisques/ddd-kit/domain';
import {
  ConsoleLogger,
  InMemoryCommandBus,
  InMemoryEventBus,
  InMemoryQueryBus,
  ObservabilityBusMiddleware,
  SystemClock,
} from '@jsisques/ddd-kit/infrastructure';
import { Inject, Module, type DynamicModule, type InjectionToken, type OnModuleInit } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, ModuleRef } from '@nestjs/core';

import { LOGGER } from '../logging/logger.token.js';
import { assertSingleton } from '../shared/assert-singleton.js';
import { findProvider } from '../shared/find-provider.js';
import { runInSpan } from '../shared/tracing.js';
import type { ICqrsOptions } from './cqrs-options.js';
import { COMMAND_HANDLED, EVENTS_HANDLED, QUERY_HANDLED } from './decorators.js';
import { COMMAND_BUS, EVENT_BUS, METRICS, QUERY_BUS } from './tokens.js';

const OPTIONS = Symbol('CQRS_OPTIONS');

const NO_METRICS: IMetrics = { increment: () => {}, observe: () => {} };

/** Provides the buses of ddd-kit and registers their handlers. Import it once, in the root module. */
@Module({})
export class CqrsModule implements OnModuleInit {
  /** The name of the handler of each command and query. */
  private readonly handlerNames = new Map<unknown, string>();

  constructor(
    @Inject(OPTIONS) private readonly options: ICqrsOptions,
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(COMMAND_BUS) private readonly commands: InMemoryCommandBus,
    @Inject(QUERY_BUS) private readonly queries: InMemoryQueryBus,
    @Inject(EVENT_BUS) private readonly events: InMemoryEventBus,
  ) {}

  static forRoot(options: ICqrsOptions = {}): DynamicModule {
    return {
      module: CqrsModule,
      global: true,
      imports: [DiscoveryModule],
      providers: [
        { provide: OPTIONS, useValue: options },
        { provide: COMMAND_BUS, useFactory: () => new InMemoryCommandBus() },
        { provide: QUERY_BUS, useFactory: () => new InMemoryQueryBus() },
        { provide: EVENT_BUS, useFactory: () => new InMemoryEventBus() },
      ],
      exports: [COMMAND_BUS, QUERY_BUS, EVENT_BUS],
    };
  }

  // NestJS runs the hooks of global modules first, so the buses are ready for the modules of the application.
  onModuleInit(): void {
    this.addMiddlewares();
    this.registerHandlers();
  }

  private addMiddlewares(): void {
    const { observability = true, commandMiddlewares = [], queryMiddlewares = [], eventMiddlewares = [] } = this.options;

    // Added first, which makes it the outermost: its span holds all the others, such as a unit of work and its commit.
    const tracing: IBusMiddleware<object> = {
      handle: (message, next) => runInSpan(this.handlerNames.get(message.constructor) ?? message.constructor.name, next),
    };
    this.commands.use(tracing);
    this.queries.use(tracing);

    if (observability) {
      const middleware = new ObservabilityBusMiddleware(
        findProvider<ILogger>(this.moduleRef, LOGGER) ?? new ConsoleLogger(),
        findProvider<IMetrics>(this.moduleRef, METRICS) ?? NO_METRICS,
        new SystemClock(),
      );
      this.commands.use(middleware);
      this.queries.use(middleware);
      this.events.use(middleware);
    }

    for (const token of commandMiddlewares) this.commands.use(this.get<IBusMiddleware<Command<unknown>>>(token));
    for (const token of queryMiddlewares) this.queries.use(this.get<IBusMiddleware<Query<unknown>>>(token));
    for (const token of eventMiddlewares) this.events.use(this.get<IBusMiddleware<readonly DomainEvent[]>>(token));
  }

  // From any module of the application, not only from the global ones.
  private get<T>(token: InjectionToken): T {
    return this.moduleRef.get<T, T>(token as string | symbol, { strict: false });
  }

  private registerHandlers(): void {
    const registered = new Set<object>();

    for (const wrapper of this.discovery.getProviders()) {
      const instance = wrapper.instance as { constructor?: unknown } | null | undefined;
      if (typeof instance !== 'object' || instance === null || registered.has(instance)) continue;
      const type = instance.constructor;
      if (typeof type !== 'function') continue;

      const command = Reflect.getMetadata(COMMAND_HANDLED, type);
      const query = Reflect.getMetadata(QUERY_HANDLED, type);
      const events = Reflect.getMetadata(EVENTS_HANDLED, type);
      if (!command && !query && !events) continue;

      assertSingleton(wrapper, type.name, 'a handler', 'Handlers must be singletons.');
      registered.add(instance);
      if (command) this.commands.register(command, instance as never);
      if (query) this.queries.register(query, instance as never);
      for (const message of [command, query]) if (message) this.handlerNames.set(message, type.name);
      // A span for each handler, which a middleware of the event bus cannot give.
      const handler = instance as IEventHandler<DomainEvent>;
      for (const event of events ?? []) {
        this.events.subscribe(event, { handle: (published) => runInSpan(type.name, () => handler.handle(published)) });
      }
    }
  }
}

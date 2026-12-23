import type { Command, IBusMiddleware, ILogger, IMetrics, Query } from '@jsisques/ddd-kit/application';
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
import { UnknownElementException } from '@nestjs/core/errors/exceptions/unknown-element.exception.js';

import { LOGGER } from '../logging/logger.token.js';
import type { ICqrsOptions } from './cqrs-options.js';
import { COMMAND_HANDLED, EVENTS_HANDLED, QUERY_HANDLED } from './decorators.js';
import { COMMAND_BUS, EVENT_BUS, METRICS, QUERY_BUS } from './tokens.js';

const OPTIONS = Symbol('CQRS_OPTIONS');

const NO_METRICS: IMetrics = { increment: () => {}, observe: () => {} };

type InstanceWrapper = ReturnType<DiscoveryService['getProviders']>[number];

function assertSingleton(wrapper: InstanceWrapper, name: string): void {
  const reason = !wrapper.isDependencyTreeStatic()
    ? 'request-scoped, directly or through a dependency'
    : wrapper.isTransient && 'transient';
  if (reason) throw new Error(`${name} cannot be a handler: it is ${reason}. Handlers must be singletons.`);
}

/** Provides the buses of ddd-kit and registers their handlers. Import it once, in the root module. */
@Module({})
export class CqrsModule implements OnModuleInit {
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

    // Added first, which makes it the outermost.
    if (observability) {
      const middleware = new ObservabilityBusMiddleware(
        this.find<ILogger>(LOGGER) ?? new ConsoleLogger(),
        this.find<IMetrics>(METRICS) ?? NO_METRICS,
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

  private find<T>(token: symbol): T | undefined {
    try {
      return this.get<T>(token);
    } catch (error) {
      if (error instanceof UnknownElementException) return undefined;
      throw error;
    }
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

      assertSingleton(wrapper, type.name);
      registered.add(instance);
      if (command) this.commands.register(command, instance as never);
      if (query) this.queries.register(query, instance as never);
      for (const event of events ?? []) this.events.subscribe(event, instance as never);
    }
  }
}

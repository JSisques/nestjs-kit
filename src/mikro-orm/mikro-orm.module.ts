import type { Command, IBusMiddleware, IUnitOfWork } from '@jsisques/ddd-kit/application';
import { UnitOfWorkCommandBusMiddleware } from '@jsisques/ddd-kit/infrastructure';
import { MikroORM, RequestContext } from '@mikro-orm/core';
import { Module, type DynamicModule } from '@nestjs/common';

import { MikroOrmDeadLetterQueue } from './mikro-orm-dead-letter-queue.js';
import { MikroOrmEventStore, type EventFactories } from './mikro-orm-event-store.js';
import { MikroOrmHealthIndicator } from './mikro-orm.health-indicator.js';
import { MikroOrmInbox } from './mikro-orm-inbox.js';
import { MikroOrmOutbox } from './mikro-orm-outbox.js';
import { MikroOrmUnitOfWork } from './mikro-orm-unit-of-work.js';
import {
  DEAD_LETTER_QUEUE,
  ENTITY_MANAGER_MIDDLEWARE,
  EVENT_STORE,
  INBOX,
  OUTBOX,
  UNIT_OF_WORK,
  UNIT_OF_WORK_MIDDLEWARE,
} from './tokens.js';

export interface IMikroOrmPersistenceOptions {
  /** How long an inbox claim of a process that crashed keeps others out. 5 minutes by default. */
  readonly inboxLeaseMs?: number;
  /** How the event store builds each event again, by its `EVENT_NAME`. It stores no other events. None by default. */
  readonly events?: EventFactories;
  /** Adds the health indicator of the database, called `database` unless `name` changes it. Off by default. */
  readonly health?: boolean | { readonly name?: string };
}

/**
 * Provides the persistence of ddd-kit over MikroORM. Import it once, in the root module, next to the
 * module of `@mikro-orm/nestjs` that configures MikroORM.
 */
@Module({})
export class MikroOrmPersistenceModule {
  static forRoot({ inboxLeaseMs = 300_000, events = {}, health = false }: IMikroOrmPersistenceOptions = {}): DynamicModule {
    if (!Number.isFinite(inboxLeaseMs) || inboxLeaseMs <= 0) {
      throw new TypeError('MikroOrmPersistenceModule: inboxLeaseMs must be a finite number > 0');
    }
    return {
      module: MikroOrmPersistenceModule,
      global: true,
      providers: [
        { provide: UNIT_OF_WORK, useFactory: (orm: MikroORM) => new MikroOrmUnitOfWork(orm), inject: [MikroORM] },
        {
          provide: UNIT_OF_WORK_MIDDLEWARE,
          useFactory: (unitOfWork: IUnitOfWork) => new UnitOfWorkCommandBusMiddleware(unitOfWork),
          inject: [UNIT_OF_WORK],
        },
        {
          provide: OUTBOX,
          useFactory: (orm: MikroORM, unitOfWork: MikroOrmUnitOfWork) => new MikroOrmOutbox(orm.em, unitOfWork),
          inject: [MikroORM, UNIT_OF_WORK],
        },
        {
          provide: EVENT_STORE,
          useFactory: (orm: MikroORM, unitOfWork: MikroOrmUnitOfWork) => new MikroOrmEventStore(orm.em, unitOfWork, events),
          inject: [MikroORM, UNIT_OF_WORK],
        },
        { provide: INBOX, useFactory: (orm: MikroORM) => new MikroOrmInbox(orm.em, inboxLeaseMs), inject: [MikroORM] },
        { provide: DEAD_LETTER_QUEUE, useFactory: (orm: MikroORM) => new MikroOrmDeadLetterQueue(orm.em), inject: [MikroORM] },
        {
          provide: ENTITY_MANAGER_MIDDLEWARE,
          useFactory: (orm: MikroORM): IBusMiddleware<Command<unknown>> => ({
            handle: (_message, next) => RequestContext.create(orm.em, next),
          }),
          inject: [MikroORM],
        },
        ...(health
          ? [
              {
                provide: MikroOrmHealthIndicator,
                useFactory: (orm: MikroORM) => new MikroOrmHealthIndicator(orm, health === true ? undefined : health.name),
                inject: [MikroORM],
              },
            ]
          : []),
      ],
      exports: [UNIT_OF_WORK, UNIT_OF_WORK_MIDDLEWARE, ENTITY_MANAGER_MIDDLEWARE, OUTBOX, INBOX, EVENT_STORE, DEAD_LETTER_QUEUE],
    };
  }
}

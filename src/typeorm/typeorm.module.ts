import type { IUnitOfWork } from '@jsisques/ddd-kit/application';
import { UnitOfWorkCommandBusMiddleware } from '@jsisques/ddd-kit/infrastructure';
import { Module, type DynamicModule } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { DEAD_LETTER_QUEUE, INBOX, OUTBOX, UNIT_OF_WORK, UNIT_OF_WORK_MIDDLEWARE } from './tokens.js';
import { TypeOrmDeadLetterQueue } from './typeorm-dead-letter-queue.js';
import { TypeOrmInbox } from './typeorm-inbox.js';
import { TypeOrmOutbox } from './typeorm-outbox.js';
import { TypeOrmUnitOfWork } from './typeorm-unit-of-work.js';

export interface ITypeOrmPersistenceOptions {
  /** How long an inbox claim of a process that crashed keeps others out. 5 minutes by default. */
  readonly inboxLeaseMs?: number;
}

/**
 * Provides the persistence of ddd-kit over TypeORM. Import it once, in the root module, next to the
 * module of `@nestjs/typeorm` that configures the default `DataSource`.
 */
@Module({})
export class TypeOrmPersistenceModule {
  static forRoot({ inboxLeaseMs = 300_000 }: ITypeOrmPersistenceOptions = {}): DynamicModule {
    if (!Number.isFinite(inboxLeaseMs) || inboxLeaseMs <= 0) {
      throw new TypeError('TypeOrmPersistenceModule: inboxLeaseMs must be a finite number > 0');
    }
    return {
      module: TypeOrmPersistenceModule,
      global: true,
      providers: [
        { provide: UNIT_OF_WORK, useFactory: (dataSource: DataSource) => new TypeOrmUnitOfWork(dataSource), inject: [DataSource] },
        {
          provide: UNIT_OF_WORK_MIDDLEWARE,
          useFactory: (unitOfWork: IUnitOfWork) => new UnitOfWorkCommandBusMiddleware(unitOfWork),
          inject: [UNIT_OF_WORK],
        },
        { provide: OUTBOX, useFactory: (unitOfWork: TypeOrmUnitOfWork) => new TypeOrmOutbox(unitOfWork), inject: [UNIT_OF_WORK] },
        {
          provide: INBOX,
          useFactory: (unitOfWork: TypeOrmUnitOfWork) => new TypeOrmInbox(unitOfWork, inboxLeaseMs),
          inject: [UNIT_OF_WORK],
        },
        {
          provide: DEAD_LETTER_QUEUE,
          useFactory: (unitOfWork: TypeOrmUnitOfWork) => new TypeOrmDeadLetterQueue(unitOfWork),
          inject: [UNIT_OF_WORK],
        },
      ],
      exports: [UNIT_OF_WORK, UNIT_OF_WORK_MIDDLEWARE, OUTBOX, INBOX, DEAD_LETTER_QUEUE],
    };
  }
}

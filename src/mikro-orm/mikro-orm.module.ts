import type { Command, IBusMiddleware, IUnitOfWork } from '@jsisques/ddd-kit/application';
import { UnitOfWorkCommandBusMiddleware } from '@jsisques/ddd-kit/infrastructure';
import { MikroORM, RequestContext } from '@mikro-orm/core';
import { Module, type DynamicModule } from '@nestjs/common';

import { MikroOrmUnitOfWork } from './mikro-orm-unit-of-work.js';
import { ENTITY_MANAGER_MIDDLEWARE, UNIT_OF_WORK, UNIT_OF_WORK_MIDDLEWARE } from './tokens.js';

/**
 * Provides the persistence of ddd-kit over MikroORM. Import it once, in the root module, next to the
 * module of `@mikro-orm/nestjs` that configures MikroORM.
 */
@Module({})
export class MikroOrmPersistenceModule {
  static forRoot(): DynamicModule {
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
          provide: ENTITY_MANAGER_MIDDLEWARE,
          useFactory: (orm: MikroORM): IBusMiddleware<Command<unknown>> => ({
            handle: (_message, next) => RequestContext.create(orm.em, next),
          }),
          inject: [MikroORM],
        },
      ],
      exports: [UNIT_OF_WORK, UNIT_OF_WORK_MIDDLEWARE, ENTITY_MANAGER_MIDDLEWARE],
    };
  }
}

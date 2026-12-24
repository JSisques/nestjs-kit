import type { IUnitOfWork } from '@jsisques/ddd-kit/application';
import { UnitOfWorkCommandBusMiddleware } from '@jsisques/ddd-kit/infrastructure';
import { Module, type DynamicModule } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { UNIT_OF_WORK, UNIT_OF_WORK_MIDDLEWARE } from './tokens.js';
import { TypeOrmUnitOfWork } from './typeorm-unit-of-work.js';

/**
 * Provides the persistence of ddd-kit over TypeORM. Import it once, in the root module, next to the
 * module of `@nestjs/typeorm` that configures the default `DataSource`.
 */
@Module({})
export class TypeOrmPersistenceModule {
  static forRoot(): DynamicModule {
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
      ],
      exports: [UNIT_OF_WORK, UNIT_OF_WORK_MIDDLEWARE],
    };
  }
}

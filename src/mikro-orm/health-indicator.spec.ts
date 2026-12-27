import { MikroORM } from '@mikro-orm/core';
import { getMikroORMToken, MikroOrmModule } from '@mikro-orm/nestjs';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';

import { describeDatabaseHealth } from '../shared/database-health.fixture.js';
import { MikroOrmHealthIndicator, MikroOrmPersistenceModule, OutboxMessageEntity } from './index.js';

describeDatabaseHealth({
  connection: (clientUrl, contextName) =>
    MikroOrmModule.forRoot({
      driver: PostgreSqlDriver,
      clientUrl,
      entities: [OutboxMessageEntity],
      ...(contextName !== undefined && { contextName, registerRequestContext: false }),
    }),
  persistence: (options) => MikroOrmPersistenceModule.forRoot(options),
  indicator: MikroOrmHealthIndicator,
  named: (contextName, name) => ({
    provide: 'AUDIT_HEALTH',
    useFactory: (orm: MikroORM) => new MikroOrmHealthIndicator(orm, name),
    inject: [getMikroORMToken(contextName)],
  }),
});

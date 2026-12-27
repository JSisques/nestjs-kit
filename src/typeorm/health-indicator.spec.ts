import { getDataSourceToken, TypeOrmModule } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';

import { describeDatabaseHealth } from '../shared/database-health.fixture.js';
import { TypeOrmHealthIndicator, TypeOrmPersistenceModule } from './index.js';

describeDatabaseHealth({
  connection: (url, name) => TypeOrmModule.forRoot({ type: 'postgres', url, ...(name !== undefined && { name }) }),
  persistence: (options) => TypeOrmPersistenceModule.forRoot(options),
  indicator: TypeOrmHealthIndicator,
  named: (dataSource, name) => ({
    provide: 'AUDIT_HEALTH',
    useFactory: (source: DataSource) => new TypeOrmHealthIndicator(source, name),
    inject: [getDataSourceToken(dataSource)],
  }),
});

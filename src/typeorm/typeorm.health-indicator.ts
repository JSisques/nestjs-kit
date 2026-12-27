import { Inject, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { HealthIndicator } from '../health/health-indicator.decorator.js';
import { SqlHealthIndicator } from '../shared/sql-health-indicator.js';

/** Readiness fails when PostgreSQL does not answer over the `DataSource`. The `health` option of `TypeOrmPersistenceModule` adds it. */
@HealthIndicator()
export class TypeOrmHealthIndicator extends SqlHealthIndicator {
  constructor(@Inject(DataSource) dataSource: DataSource, @Optional() name?: string) {
    super((sql) => dataSource.query(sql), name);
  }
}

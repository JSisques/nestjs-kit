import type { IHealthIndicator, IHealthResult } from '@jsisques/ddd-kit/application';
import { Inject, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';

import { HealthIndicator } from '../health/health-indicator.decorator.js';

/** Readiness fails when PostgreSQL does not answer over the `DataSource`. The `health` option of `TypeOrmPersistenceModule` adds it. */
@HealthIndicator()
export class TypeOrmHealthIndicator implements IHealthIndicator {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Optional() readonly name = 'database',
  ) {}

  async check(): Promise<IHealthResult> {
    await this.dataSource.query('select 1');
    return { status: 'healthy' };
  }
}

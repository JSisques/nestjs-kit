import type { IHealthIndicator, IHealthResult } from '@jsisques/ddd-kit/application';
import { MikroORM } from '@mikro-orm/core';
import { Inject, Optional } from '@nestjs/common';

import { HealthIndicator } from '../health/health-indicator.decorator.js';

/** Readiness fails when PostgreSQL does not answer over the connection of MikroORM. The `health` option of `MikroOrmPersistenceModule` adds it. */
@HealthIndicator()
export class MikroOrmHealthIndicator implements IHealthIndicator {
  constructor(
    @Inject(MikroORM) private readonly orm: MikroORM,
    @Optional() readonly name = 'database',
  ) {}

  async check(): Promise<IHealthResult> {
    await this.orm.em.getConnection().execute('select 1');
    return { status: 'healthy' };
  }
}

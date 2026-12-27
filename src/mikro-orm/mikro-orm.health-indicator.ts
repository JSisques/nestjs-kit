import { MikroORM } from '@mikro-orm/core';
import { Inject, Optional } from '@nestjs/common';

import { HealthIndicator } from '../health/health-indicator.decorator.js';
import { SqlHealthIndicator } from '../shared/sql-health-indicator.js';

/** Readiness fails when PostgreSQL does not answer over the connection of MikroORM. The `health` option of `MikroOrmPersistenceModule` adds it. */
@HealthIndicator()
export class MikroOrmHealthIndicator extends SqlHealthIndicator {
  constructor(@Inject(MikroORM) orm: MikroORM, @Optional() name?: string) {
    super((sql) => orm.em.getConnection().execute(sql), name);
  }
}

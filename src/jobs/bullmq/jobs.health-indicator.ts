import type { IHealthIndicator, IHealthResult } from '@jsisques/ddd-kit/application';
import { Inject } from '@nestjs/common';
import type { Redis } from 'ioredis';

import { HealthIndicator } from '../../health/health-indicator.decorator.js';
import { REDIS } from './tokens.js';

/** Readiness fails without Redis. List it in the `providers` of an application that runs jobs. */
@HealthIndicator()
export class JobsHealthIndicator implements IHealthIndicator {
  readonly name = 'jobs';

  constructor(@Inject(REDIS) private readonly client: Pick<Redis, 'status' | 'ping'>) {}

  async check(): Promise<IHealthResult> {
    if (this.client.status !== 'ready') return { status: 'unhealthy' };
    await this.client.ping();
    return { status: 'healthy' };
  }
}

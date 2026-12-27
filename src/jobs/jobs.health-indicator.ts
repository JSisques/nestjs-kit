import type { IHealthIndicator, IHealthResult } from '@jsisques/ddd-kit/application';
import { Inject } from '@nestjs/common';

import { HealthIndicator } from '../health/health-indicator.decorator.js';
import type { IJobsBackend } from './backend.js';
import { BACKEND } from './tokens.js';

/** Readiness fails without the backend of the jobs. List it in the `providers` of an application that runs jobs. */
@HealthIndicator()
export class JobsHealthIndicator implements IHealthIndicator {
  readonly name = 'jobs';

  constructor(@Inject(BACKEND) private readonly backend: Pick<IJobsBackend, 'check'>) {}

  async check(): Promise<IHealthResult> {
    await this.backend.check();
    return { status: 'healthy' };
  }
}

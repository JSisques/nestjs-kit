import type { IHealthIndicator, IHealthResult } from '@jsisques/ddd-kit/application';

import { HealthIndicator } from '../health/health-indicator.decorator.js';
import type { IJobsBackend } from './backend.js';

/** Readiness fails when a watched schedule has not finished well for too long. The backend has the dates, for every replica. */
@HealthIndicator()
export class SchedulesHealthIndicator implements IHealthIndicator {
  readonly name = 'schedules';

  constructor(
    private readonly backend: Pick<IJobsBackend, 'scheduleDates'>,
    private readonly prefix: string,
    /** The `maxSilenceMs` of each queue. */
    readonly watched: ReadonlyMap<string, number>,
  ) {}

  async check(): Promise<IHealthResult> {
    const silent: { queue: string; lastGoodRun: string | null }[] = [];
    for (const [queue, maxSilenceMs] of this.watched) {
      const { since, finished } = await this.backend.scheduleDates({ prefix: this.prefix, queue });
      if (Date.now() - (finished ?? since) > maxSilenceMs) {
        silent.push({ queue, lastGoodRun: finished === undefined ? null : new Date(finished).toISOString() });
      }
    }
    return silent.length > 0 ? { status: 'unhealthy', details: { schedules: silent } } : { status: 'healthy' };
  }
}

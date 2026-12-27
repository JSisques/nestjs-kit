import type { IHealthIndicator, IHealthResult } from '@jsisques/ddd-kit/application';
import type { Redis } from 'ioredis';

import { HealthIndicator } from '../../health/health-indicator.decorator.js';

/** One hash for each application. The keys of BullMQ have the queue and one more part. */
const keyOf = (prefix: string): string => `${prefix}:schedules`;

/** Stores when a schedule was first seen, unless it is stored already. */
export const storeFirstSeen = (client: Redis, prefix: string, queue: string): Promise<number> =>
  client.hsetnx(keyOf(prefix), `${queue}:since`, Date.now());

/** Stores that a run has just finished well. */
export const storeGoodRun = (client: Redis, prefix: string, queue: string): Promise<number> =>
  client.hset(keyOf(prefix), `${queue}:finished`, Date.now());

/** Readiness fails when a watched schedule has not finished well for too long. The dates are in Redis, for every replica. */
@HealthIndicator()
export class SchedulesHealthIndicator implements IHealthIndicator {
  readonly name = 'schedules';

  constructor(
    private readonly client: Redis,
    private readonly prefix: string,
    /** The `maxSilenceMs` of each queue. */
    readonly watched: ReadonlyMap<string, number>,
  ) {}

  async check(): Promise<IHealthResult> {
    if (this.client.status !== 'ready') return { status: 'unhealthy', details: { reason: 'Redis is not connected' } };

    const silent: { queue: string; lastGoodRun: string | null }[] = [];
    for (const [queue, maxSilenceMs] of this.watched) {
      const [since, finished] = await this.client.hmget(keyOf(this.prefix), `${queue}:since`, `${queue}:finished`);
      const last = finished ?? since;
      // Its job has not started yet, or Redis lost its data, and the schedule with it.
      if (last == null) await storeFirstSeen(this.client, this.prefix, queue);
      else if (Date.now() - Number(last) > maxSilenceMs) {
        silent.push({ queue, lastGoodRun: finished == null ? null : new Date(Number(finished)).toISOString() });
      }
    }
    return silent.length > 0 ? { status: 'unhealthy', details: { schedules: silent } } : { status: 'healthy' };
  }
}

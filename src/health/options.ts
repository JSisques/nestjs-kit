import type { IHealthAggregatorOptions } from '@jsisques/ddd-kit/application';

export const OPTIONS = Symbol('HEALTH_OPTIONS');

export interface IHealthOptions extends IHealthAggregatorOptions {
  /** `/health/live` by default. */
  readonly livePath?: string;
  /** `/health/ready` by default. */
  readonly readyPath?: string;
}

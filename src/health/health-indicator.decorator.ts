import type { IHealthIndicator } from '@jsisques/ddd-kit/application';
import { SetMetadata } from '@nestjs/common';

export const HEALTH_INDICATOR = Symbol('HEALTH_INDICATOR');

/** Marks a provider that readiness runs. */
export function HealthIndicator(): (target: new (...args: never[]) => IHealthIndicator) => void {
  return SetMetadata(HEALTH_INDICATOR, true);
}

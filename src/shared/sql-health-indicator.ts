import type { IHealthIndicator, IHealthResult } from '@jsisques/ddd-kit/application';

/** Readiness fails when the database does not answer. Each adapter extends it with its connection and `@HealthIndicator()`. */
export class SqlHealthIndicator implements IHealthIndicator {
  constructor(
    private readonly query: (sql: string) => Promise<unknown>,
    readonly name = 'database',
  ) {}

  async check(): Promise<IHealthResult> {
    await this.query('select 1');
    return { status: 'healthy' };
  }
}

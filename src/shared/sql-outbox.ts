import {
  assertValidOutboxLease,
  assertValidOutboxLimit,
  type IntegrationEvent,
  type IOutbox,
  type IOutboxClaim,
  type OutboxEntry,
} from '@jsisques/ddd-kit/application';
import { generateUuidV7 } from '@jsisques/ddd-kit/domain';
import { UnitOfWorkNotActiveException } from '@jsisques/ddd-kit/infrastructure';

import type { ISqlSession } from './sql-session.js';
import { withTraceContext } from './tracing.js';

interface IRow {
  id: string;
  position: string | number | bigint;
  event: string;
  appended_at: string | Date;
}

const COLUMNS = 'id, position, event::text as event, appended_at';

const toEntry = ({ id, event, appended_at }: IRow): OutboxEntry => {
  const stored = JSON.parse(event) as IntegrationEvent;
  return { id, event: { ...stored, occurredAt: new Date(stored.occurredAt) }, appendedAt: new Date(appended_at) };
};

/** `IOutbox` in PostgreSQL, for the outbox of each ORM. */
export class SqlOutbox implements IOutbox {
  constructor(
    private readonly session: ISqlSession,
    private readonly unitOfWork: { readonly isRunning: boolean },
  ) {}

  async append(event: IntegrationEvent): Promise<void> {
    if (!this.unitOfWork.isRunning) throw new UnitOfWorkNotActiveException();
    await this.session.query<IRow>(`insert into ${this.session.table()} (id, event, appended_at) values (?, ?, statement_timestamp())`, [
      generateUuidV7(),
      JSON.stringify(withTraceContext(event)),
    ]);
  }

  async readPending(limit?: number): Promise<readonly OutboxEntry[]> {
    if (limit !== undefined) assertValidOutboxLimit(limit);
    // `limit null` is no limit.
    const rows = await this.session.query<IRow>(`select ${COLUMNS} from ${this.session.table()} order by position limit ?`, [limit ?? null]);
    return rows.map(toEntry);
  }

  async claimPending({ claimant, limit, leaseMs }: IOutboxClaim): Promise<readonly OutboxEntry[]> {
    assertValidOutboxLimit(limit);
    assertValidOutboxLease(leaseMs);
    const table = this.session.table();
    // Materialized, so the rows are picked and locked once: a subquery could be run again and exceed the limit.
    const rows = await this.session.query<IRow>(
      `with free as materialized (
        select id from ${table} where claimed_until is null or claimed_until <= statement_timestamp()
        order by position limit ? for update skip locked
      )
      update ${table} as entry set claimant = ?, claimed_until = statement_timestamp() + ? * interval '1 millisecond'
      from free where entry.id = free.id
      returning entry.id, entry.position, entry.event::text as event, entry.appended_at`,
      [limit, claimant, leaseMs],
    );
    // An update returns its rows in any order.
    return rows.sort((a, b) => (BigInt(a.position) < BigInt(b.position) ? -1 : 1)).map(toEntry);
  }

  async release(claimant: string): Promise<void> {
    await this.session.query<IRow>(`update ${this.session.table()} set claimant = null, claimed_until = null where claimant = ?`, [claimant]);
  }

  markSent(id: string): Promise<void> {
    return this.remove(id);
  }

  discard(id: string): Promise<void> {
    return this.remove(id);
  }

  private async remove(id: string): Promise<void> {
    await this.session.query<IRow>(`delete from ${this.session.table()} where id = ?`, [id]);
  }
}

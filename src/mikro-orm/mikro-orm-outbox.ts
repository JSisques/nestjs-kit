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
import type { EntityManager } from '@mikro-orm/core';
import type { EntityManager as SqlEntityManager } from '@mikro-orm/postgresql';

import type { MikroOrmUnitOfWork } from './mikro-orm-unit-of-work.js';
import { OutboxMessageEntity } from './outbox-message.entity.js';
import { tableOf } from './table-of.js';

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

/**
 * `IOutbox` over `OutboxMessageEntity`. An entry is appended in the transaction of the running unit
 * of work, so it is committed or discarded with its data. Events are stored as JSON.
 */
export class MikroOrmOutbox implements IOutbox {
  constructor(
    private readonly em: EntityManager,
    private readonly unitOfWork: MikroOrmUnitOfWork,
  ) {}

  async append(event: IntegrationEvent): Promise<void> {
    if (!this.unitOfWork.isRunning) throw new UnitOfWorkNotActiveException();
    await this.execute(`insert into ${this.table()} (id, event, appended_at) values (?, ?, statement_timestamp())`, [
      generateUuidV7(),
      JSON.stringify(event),
    ]);
  }

  async readPending(limit?: number): Promise<readonly OutboxEntry[]> {
    if (limit !== undefined) assertValidOutboxLimit(limit);
    // `limit null` is no limit.
    const rows = await this.execute(`select ${COLUMNS} from ${this.table()} order by position limit ?`, [limit ?? null]);
    return rows.map(toEntry);
  }

  async claimPending({ claimant, limit, leaseMs }: IOutboxClaim): Promise<readonly OutboxEntry[]> {
    assertValidOutboxLimit(limit);
    assertValidOutboxLease(leaseMs);
    const table = this.table();
    // Materialized, so the rows are picked and locked once: a subquery could be run again and exceed the limit.
    const rows = await this.execute(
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
    await this.execute(`update ${this.table()} set claimant = null, claimed_until = null where claimant = ?`, [claimant]);
  }

  markSent(id: string): Promise<void> {
    return this.remove(id);
  }

  discard(id: string): Promise<void> {
    return this.remove(id);
  }

  private async remove(id: string): Promise<void> {
    await this.execute(`delete from ${this.table()} where id = ?`, [id]);
  }

  private table(): string {
    return tableOf(this.em, OutboxMessageEntity);
  }

  /** In the running transaction, if there is one. */
  private execute(sql: string, params: unknown[]): Promise<IRow[]> {
    return (this.em as SqlEntityManager).execute<IRow[]>(sql, params);
  }
}

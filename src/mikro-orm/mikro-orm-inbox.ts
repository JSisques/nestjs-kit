import type { IInbox, InboxClaim } from '@jsisques/ddd-kit/application';
import { generateUuidV7 } from '@jsisques/ddd-kit/domain';
import type { EntityManager, QueryResult } from '@mikro-orm/core';
import type { EntityManager as SqlEntityManager } from '@mikro-orm/postgresql';

import { InboxMessageEntity } from './inbox-message.entity.js';
import { tableOf } from './table-of.js';

interface IRow {
  token: string | null;
  value: string | null;
}

/**
 * `IInbox` over `InboxMessageEntity`. Each operation joins the running transaction, if there is one,
 * and otherwise commits on its own. Values are stored as JSON, and processed ids stay
 * until the application calls `prune`.
 *
 * Claim, handle and complete inside one run of the unit of work to handle a message exactly once: a
 * duplicate waits for that run to end, and a failure discards the claim with the data.
 */
export class MikroOrmInbox implements IInbox {
  constructor(
    private readonly em: EntityManager,
    /** How long a claim that nothing completes or releases keeps others out. */
    private readonly leaseMs: number,
  ) {}

  async claim(id: string): Promise<InboxClaim> {
    const token = generateUuidV7();
    // One statement, so the row cannot change between the claim and the reading of what holds it. It
    // takes the row also when held, changing nothing unless its claim has expired.
    const [row] = await this.execute(
      `insert into ${this.table()} as message (id, token, expires_at)
      values (?, ?, statement_timestamp() + ? * interval '1 millisecond')
      on conflict (id) do update set
        token = case when message.expires_at <= statement_timestamp() then excluded.token else message.token end,
        expires_at = case when message.expires_at <= statement_timestamp() then excluded.expires_at else message.expires_at end
      returning token, value::text as value`,
      [id, token, this.leaseMs],
    );
    if (row?.token === token) return { status: 'claimed', token };
    if (row?.token !== null) return { status: 'in-progress' };
    return { status: 'processed', value: row.value === null ? undefined : (JSON.parse(row.value) as unknown) };
  }

  async complete(id: string, token: string, value?: unknown): Promise<void> {
    await this.execute(
      `update ${this.table()} set token = null, expires_at = null, processed_at = statement_timestamp(), value = ?
      where id = ? and token = ?`,
      [value === undefined ? null : JSON.stringify(value), id, token],
    );
  }

  async release(id: string, token: string): Promise<void> {
    // A processed message has no token, so it is never deleted.
    await this.execute(`delete from ${this.table()} where id = ? and token = ?`, [id, token]);
  }

  async prune(processedBefore: Date): Promise<number> {
    // A claim in progress has no `processed_at`, so it never matches.
    const { affectedRows } = await (this.em as SqlEntityManager).execute<QueryResult>(
      `delete from ${this.table()} where processed_at < ?`,
      [processedBefore],
      'run',
    );
    return affectedRows;
  }

  private table(): string {
    return tableOf(this.em, InboxMessageEntity);
  }

  /** In the running transaction, if there is one. */
  private execute(sql: string, params: unknown[]): Promise<IRow[]> {
    return (this.em as SqlEntityManager).execute<IRow[]>(sql, params);
  }
}

/**
 * What the SQL of the outbox, the inbox, the event store and the dead letter queue needs from an ORM,
 * for one of their tables. A statement has `?` placeholders and runs in the running transaction, if there is one.
 */
export interface ISqlSession {
  /** The rows that `sql` returns. */
  query<TRow>(sql: string, params: readonly unknown[]): Promise<TRow[]>;
  /** The number of rows that `sql` changes. */
  affectedRows(sql: string, params: readonly unknown[]): Promise<number>;
  /** Quoted name of the table. */
  table(): string;
}

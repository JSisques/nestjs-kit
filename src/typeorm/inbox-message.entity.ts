import { EntitySchema } from 'typeorm';

interface IInboxMessage {
  id: string;
  token: string | null;
  expiresAt: Date | null;
  processedAt: Date | null;
  value: unknown;
}

/**
 * Table of `TypeOrmInbox`. Add it to the `entities` of the `DataSource`, so the migrations of the
 * application create it. It is that of `/mikro-orm`. Its columns are named, which the usual naming
 * strategies keep.
 */
export const InboxMessageEntity = new EntitySchema<IInboxMessage>({
  name: 'InboxMessage',
  tableName: 'inbox_messages',
  columns: {
    id: { name: 'id', type: 'text', primary: true, primaryKeyConstraintName: 'inbox_messages_pkey' },
    /** Of the current claim; null once the message is processed. */
    token: { name: 'token', type: 'text', nullable: true },
    expiresAt: { name: 'expires_at', type: 'timestamptz', nullable: true },
    /** Null until then. `prune` selects by it the rows that it deletes. */
    processedAt: { name: 'processed_at', type: 'timestamptz', nullable: true },
    /** SQL null when completed without a value, which the JSON `null` is not. */
    value: { name: 'value', type: 'json', nullable: true },
  },
});

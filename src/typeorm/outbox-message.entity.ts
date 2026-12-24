import { EntitySchema } from 'typeorm';

interface IOutboxMessage {
  id: string;
  position: string;
  event: unknown;
  appendedAt: Date;
  claimant: string | null;
  claimedUntil: Date | null;
}

/**
 * Table of `TypeOrmOutbox`. Add it to the `entities` of the `DataSource`, so the migrations of the
 * application create it. It is that of `/mikro-orm`. Its columns are named, which the usual naming
 * strategies keep.
 */
export const OutboxMessageEntity = new EntitySchema<IOutboxMessage>({
  name: 'OutboxMessage',
  tableName: 'outbox_messages',
  columns: {
    id: { name: 'id', type: 'text', primary: true, primaryKeyConstraintName: 'outbox_messages_pkey' },
    // The order of the appends, which the ids do not give across processes. Unique for its index: every claim sorts by it.
    position: { name: 'position', type: 'bigint', generated: 'increment' },
    // `jsonb` rejects the character U+0000 and reorders keys.
    event: { name: 'event', type: 'json' },
    appendedAt: { name: 'appended_at', type: 'timestamptz' },
    claimant: { name: 'claimant', type: 'text', nullable: true },
    claimedUntil: { name: 'claimed_until', type: 'timestamptz', nullable: true },
  },
  uniques: [{ name: 'outbox_messages_position_unique', columns: ['position'] }],
});

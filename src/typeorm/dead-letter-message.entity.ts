import { EntitySchema } from 'typeorm';

interface IDeadLetterMessageRow {
  id: string;
  position: string;
  event: unknown;
  lastError: unknown;
  attempts: number;
  recordedAt: Date;
}

/**
 * Table of `TypeOrmDeadLetterQueue`. Add it to the `entities` of the `DataSource`, so the migrations of
 * the application create it. It is that of `/mikro-orm`. Its columns are named, which the usual naming
 * strategies keep.
 */
export const DeadLetterMessageEntity = new EntitySchema<IDeadLetterMessageRow>({
  name: 'DeadLetterMessage',
  tableName: 'dead_letter_messages',
  columns: {
    id: { name: 'id', type: 'text', primary: true, primaryKeyConstraintName: 'dead_letter_messages_pkey' },
    // The order of the records, which the ids do not give across processes.
    position: { name: 'position', type: 'bigint', generated: 'increment' },
    // `jsonb` rejects the character U+0000 and reorders keys.
    event: { name: 'event', type: 'json' },
    lastError: { name: 'last_error', type: 'json' },
    attempts: { name: 'attempts', type: 'integer' },
    recordedAt: { name: 'recorded_at', type: 'timestamptz' },
  },
  uniques: [{ name: 'dead_letter_messages_position_unique', columns: ['position'] }],
});

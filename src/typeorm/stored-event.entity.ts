import { EntitySchema } from 'typeorm';

interface IStoredEventRow {
  position: string;
  stream: string;
  version: number;
  name: string;
  event: unknown;
}

/**
 * Table of `TypeOrmEventStore`. Add it to the `entities` of the `DataSource`, so the migrations of the
 * application create it. It is that of `/mikro-orm`. Its columns are named, which the usual naming
 * strategies keep.
 */
export const StoredEventEntity = new EntitySchema<IStoredEventRow>({
  name: 'StoredEvent',
  tableName: 'stored_events',
  columns: {
    /** In the global order, which is also the order of the commits. */
    position: { name: 'position', type: 'bigint', primary: true, generated: 'increment', primaryKeyConstraintName: 'stored_events_pkey' },
    stream: { name: 'stream', type: 'text' },
    version: { name: 'version', type: 'integer' },
    /** `EVENT_NAME` of its class. */
    name: { name: 'name', type: 'text' },
    // `jsonb` rejects the character U+0000 and reorders keys.
    event: { name: 'event', type: 'json' },
  },
  uniques: [{ name: 'stored_events_stream_version_unique', columns: ['stream', 'version'] }],
});

import { defineEntity, p } from '@mikro-orm/core';

/**
 * Table of `MikroOrmEventStore`. Add it to the `entities` of MikroORM, so the migrations of the
 * application create it. Its column names are fixed, whatever the naming strategy.
 */
export const StoredEventEntity = defineEntity({
  name: 'StoredEvent',
  tableName: 'stored_events',
  uniques: [{ properties: ['stream', 'version'] }],
  properties: {
    /** In the global order, which is also the order of the commits. */
    position: p.bigint().fieldName('position').autoincrement().primary(),
    stream: p.text().fieldName('stream'),
    version: p.integer().fieldName('version'),
    /** `EVENT_NAME` of its class. */
    name: p.text().fieldName('name'),
    // `jsonb` rejects the character U+0000 and reorders keys.
    event: p.json().fieldName('event').columnType('json'),
  },
});

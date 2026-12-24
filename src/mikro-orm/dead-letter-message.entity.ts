import { defineEntity, p } from '@mikro-orm/core';

/**
 * Table of `MikroOrmDeadLetterQueue`. Add it to the `entities` of MikroORM, so the migrations of the
 * application create it. Its column names are fixed, whatever the naming strategy.
 */
export const DeadLetterMessageEntity = defineEntity({
  name: 'DeadLetterMessage',
  tableName: 'dead_letter_messages',
  properties: {
    id: p.text().fieldName('id').primary(),
    // The order of the records, which the ids do not give across processes.
    position: p.bigint().fieldName('position').autoincrement().unique(),
    // `jsonb` rejects the character U+0000 and reorders keys.
    event: p.json().fieldName('event').columnType('json'),
    lastError: p.json().fieldName('last_error').columnType('json'),
    attempts: p.integer().fieldName('attempts'),
    recordedAt: p.datetime().fieldName('recorded_at'),
  },
});

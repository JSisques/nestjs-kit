import { defineEntity, p } from '@mikro-orm/core';

/**
 * Table of `MikroOrmInbox`. Add it to the `entities` of MikroORM, so the migrations of the
 * application create it. Its column names are fixed, whatever the naming strategy.
 */
export const InboxMessageEntity = defineEntity({
  name: 'InboxMessage',
  tableName: 'inbox_messages',
  properties: {
    id: p.text().fieldName('id').primary(),
    /** Of the current claim; null once the message is processed. */
    token: p.text().fieldName('token').nullable(),
    expiresAt: p.datetime().fieldName('expires_at').nullable(),
    /** Null until then. The application selects by it the rows that it deletes. */
    processedAt: p.datetime().fieldName('processed_at').nullable(),
    /** SQL null when completed without a value, which the JSON `null` is not. */
    value: p.json().fieldName('value').columnType('json').nullable(),
  },
});

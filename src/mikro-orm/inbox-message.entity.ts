import { defineEntity, p } from '@mikro-orm/core';

/**
 * Table of `MikroOrmInbox`. Add it to the `entities` of MikroORM, so the migrations of the
 * application create it. Its column names are fixed, whatever the naming strategy.
 */
export const InboxMessageEntity = defineEntity({
  name: 'InboxMessage',
  tableName: 'inbox_messages',
  properties: {
    id: p.text().primary(),
    /** Of the current claim; null once the message is processed. */
    token: p.text().nullable(),
    expiresAt: p.datetime().name('expires_at').nullable(),
    /** SQL null when completed without a value, which the JSON `null` is not. */
    value: p.json().columnType('json').nullable(),
  },
});

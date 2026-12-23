import { defineEntity, p } from '@mikro-orm/core';

/**
 * Table of `MikroOrmOutbox`. Add it to the `entities` of MikroORM, so the migrations of the
 * application create it. Its column names are fixed, whatever the naming strategy.
 */
export const OutboxMessageEntity = defineEntity({
  name: 'OutboxMessage',
  tableName: 'outbox_messages',
  properties: {
    id: p.text().name('id').primary(),
    // The order of the appends, which the ids do not give across processes. Unique for its index: every claim sorts by it.
    position: p.bigint().name('position').autoincrement().unique(),
    // `jsonb` rejects the character U+0000 and reorders keys.
    event: p.json().name('event').columnType('json'),
    appendedAt: p.datetime().name('appended_at'),
    claimant: p.text().name('claimant').nullable(),
    claimedUntil: p.datetime().name('claimed_until').nullable(),
  },
});

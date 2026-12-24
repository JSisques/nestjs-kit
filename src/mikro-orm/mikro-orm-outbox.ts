import type { EntityManager } from '@mikro-orm/core';

import { SqlOutbox } from '../shared/sql-outbox.js';
import { mikroOrmSession } from './mikro-orm-session.js';
import type { MikroOrmUnitOfWork } from './mikro-orm-unit-of-work.js';
import { OutboxMessageEntity } from './outbox-message.entity.js';

/**
 * `IOutbox` over `OutboxMessageEntity`. An entry is appended in the transaction of the running unit
 * of work, so it is committed or discarded with its data. Events are stored as JSON.
 */
export class MikroOrmOutbox extends SqlOutbox {
  constructor(em: EntityManager, unitOfWork: MikroOrmUnitOfWork) {
    super(mikroOrmSession(em, OutboxMessageEntity), unitOfWork);
  }
}

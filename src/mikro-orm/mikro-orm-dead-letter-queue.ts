import type { EntityManager } from '@mikro-orm/core';

import { SqlDeadLetterQueue } from '../shared/sql-dead-letter-queue.js';
import { DeadLetterMessageEntity } from './dead-letter-message.entity.js';
import { mikroOrmSession } from './mikro-orm-session.js';

/**
 * `IDeadLetterQueue` over `DeadLetterMessageEntity`. Each operation joins the running transaction, if
 * there is one, and otherwise commits on its own. An error is stored as its name, message, stack,
 * code, cause and errors; entries are kept until they are removed.
 */
export class MikroOrmDeadLetterQueue extends SqlDeadLetterQueue {
  constructor(em: EntityManager) {
    super(mikroOrmSession(em, DeadLetterMessageEntity));
  }
}

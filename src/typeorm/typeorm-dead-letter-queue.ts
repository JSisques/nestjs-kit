import { SqlDeadLetterQueue } from '../shared/sql-dead-letter-queue.js';
import { DeadLetterMessageEntity } from './dead-letter-message.entity.js';
import { typeOrmSession } from './typeorm-session.js';
import type { TypeOrmUnitOfWork } from './typeorm-unit-of-work.js';

/**
 * `IDeadLetterQueue` over `DeadLetterMessageEntity`. Each operation joins the running transaction, if
 * there is one, and otherwise commits on its own. An error is stored as its name, message, stack,
 * code, cause and errors; entries are kept until they are removed.
 */
export class TypeOrmDeadLetterQueue extends SqlDeadLetterQueue {
  constructor(unitOfWork: TypeOrmUnitOfWork) {
    super(typeOrmSession(unitOfWork, DeadLetterMessageEntity));
  }
}

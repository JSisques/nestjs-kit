import { SqlOutbox } from '../shared/sql-outbox.js';
import { OutboxMessageEntity } from './outbox-message.entity.js';
import { typeOrmSession } from './typeorm-session.js';
import type { TypeOrmUnitOfWork } from './typeorm-unit-of-work.js';

/**
 * `IOutbox` over `OutboxMessageEntity`. An entry is appended in the transaction of the running unit
 * of work, so it is committed or discarded with its data. Events are stored as JSON.
 */
export class TypeOrmOutbox extends SqlOutbox {
  constructor(unitOfWork: TypeOrmUnitOfWork) {
    super(typeOrmSession(unitOfWork, OutboxMessageEntity), unitOfWork);
  }
}

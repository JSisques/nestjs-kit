import { SqlEventStore, type EventFactories } from '../shared/sql-event-store.js';
import { StoredEventEntity } from './stored-event.entity.js';
import { typeOrmSession } from './typeorm-session.js';
import type { TypeOrmUnitOfWork } from './typeorm-unit-of-work.js';

export type { EventFactories, StoredEventData } from '../shared/sql-event-store.js';

/**
 * `IEventStore` over `StoredEventEntity`. An append joins the running unit of work, so it is committed
 * or discarded with its data, and otherwise commits on its own. Events are stored as JSON.
 *
 * Appends run one at a time: each one holds a lock until its transaction ends. Positions are then
 * committed in order, so a reader that resumes after the last one it saw never skips an event.
 */
export class TypeOrmEventStore extends SqlEventStore {
  constructor(unitOfWork: TypeOrmUnitOfWork, events: EventFactories) {
    super(typeOrmSession(unitOfWork, StoredEventEntity), unitOfWork, events, 'TypeOrmPersistenceModule');
  }
}

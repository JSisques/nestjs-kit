import type { EntityManager } from '@mikro-orm/core';

import { SqlEventStore, type EventFactories } from '../shared/sql-event-store.js';
import { mikroOrmSession } from './mikro-orm-session.js';
import type { MikroOrmUnitOfWork } from './mikro-orm-unit-of-work.js';
import { StoredEventEntity } from './stored-event.entity.js';

export type { EventFactories, StoredEventData } from '../shared/sql-event-store.js';

/**
 * `IEventStore` over `StoredEventEntity`. An append joins the running unit of work, so it is committed
 * or discarded with its data, and otherwise commits on its own. Events are stored as JSON.
 *
 * Appends run one at a time: each one holds a lock until its transaction ends. Positions are then
 * committed in order, so a reader that resumes after the last one it saw never skips an event.
 */
export class MikroOrmEventStore extends SqlEventStore {
  constructor(em: EntityManager, unitOfWork: MikroOrmUnitOfWork, events: EventFactories) {
    super(mikroOrmSession(em, StoredEventEntity), unitOfWork, events, 'MikroOrmPersistenceModule');
  }
}

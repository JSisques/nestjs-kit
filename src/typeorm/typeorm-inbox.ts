import { SqlInbox } from '../shared/sql-inbox.js';
import { InboxMessageEntity } from './inbox-message.entity.js';
import { typeOrmSession } from './typeorm-session.js';
import type { TypeOrmUnitOfWork } from './typeorm-unit-of-work.js';

/**
 * `IInbox` over `InboxMessageEntity`. Each operation joins the running transaction, if there is one,
 * and otherwise commits on its own. Values are stored as JSON, and processed ids stay
 * until the application calls `prune`.
 *
 * Claim, handle and complete inside one run of the unit of work to handle a message exactly once: a
 * duplicate waits for that run to end, and a failure discards the claim with the data.
 */
export class TypeOrmInbox extends SqlInbox {
  constructor(
    unitOfWork: TypeOrmUnitOfWork,
    /** How long a claim that nothing completes or releases keeps others out. */
    leaseMs: number,
  ) {
    super(typeOrmSession(unitOfWork, InboxMessageEntity), leaseMs);
  }
}

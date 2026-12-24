/** Injection token of the `IUnitOfWork` of ddd-kit, which is a `TypeOrmUnitOfWork`. */
export const UNIT_OF_WORK = Symbol('UNIT_OF_WORK');

/** Token of the middleware that runs each command in the unit of work, for `commandMiddlewares` of `CqrsModule`. */
export const UNIT_OF_WORK_MIDDLEWARE = Symbol('UNIT_OF_WORK_MIDDLEWARE');

/** Injection token of the `IEventStore` of ddd-kit, which is a `TypeOrmEventStore`. */
export const EVENT_STORE = Symbol('EVENT_STORE');

export { DEAD_LETTER_QUEUE, INBOX, OUTBOX } from '../shared/messaging-tokens.js';

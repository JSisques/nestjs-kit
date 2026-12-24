/** Injection token of the `IUnitOfWork` of ddd-kit, which is a `MikroOrmUnitOfWork`. */
export const UNIT_OF_WORK = Symbol('UNIT_OF_WORK');

/** Token of the middleware that runs each command in the unit of work, for `commandMiddlewares` of `CqrsModule`. */
export const UNIT_OF_WORK_MIDDLEWARE = Symbol('UNIT_OF_WORK_MIDDLEWARE');

/** Token of the middleware that gives each message its own `EntityManager`, for queries and events. */
export const ENTITY_MANAGER_MIDDLEWARE = Symbol('ENTITY_MANAGER_MIDDLEWARE');

/** Injection token of the `IOutbox` of ddd-kit, which is a `MikroOrmOutbox`. */
export const OUTBOX = Symbol('OUTBOX');

/** Injection token of the `IEventStore` of ddd-kit, which is a `MikroOrmEventStore`. */
export const EVENT_STORE = Symbol('EVENT_STORE');

/** Injection token of the `IInbox` of ddd-kit, which is a `MikroOrmInbox`. */
export const INBOX = Symbol('INBOX');

/** Injection token of the `IDeadLetterQueue` of ddd-kit, which is a `MikroOrmDeadLetterQueue`. */
export const DEAD_LETTER_QUEUE = Symbol('DEAD_LETTER_QUEUE');

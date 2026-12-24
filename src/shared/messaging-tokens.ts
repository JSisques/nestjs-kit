/** Injection token of the `IOutbox` of ddd-kit, which the persistence module of either ORM provides. */
export const OUTBOX = Symbol('OUTBOX');

/** Injection token of the `IInbox` of ddd-kit, which the persistence module of either ORM provides. */
export const INBOX = Symbol('INBOX');

/** Injection token of the `IDeadLetterQueue` of ddd-kit, which the persistence module of either ORM provides. */
export const DEAD_LETTER_QUEUE = Symbol('DEAD_LETTER_QUEUE');

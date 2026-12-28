/** Injection token of the `IMessageConsumer` of ddd-kit. Its `deliver` replays a dead letter. */
export const MESSAGE_CONSUMER = Symbol('MESSAGE_CONSUMER');

/** Not exported: what carries the events, an `IMessagingBackend`. */
export const BACKEND = Symbol('MESSAGING_BACKEND');

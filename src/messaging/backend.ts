import type { IntegrationEvent } from '@jsisques/ddd-kit/application';

/** A message as the backend gives it. */
export interface IMessageDelivery {
  /** The id that the backend has, which is not the one of the event. */
  readonly id: string | undefined;
  readonly data: unknown;
}

/** The message is not an event, so delivering it again would not fix it. */
export class BrokenMessageError extends Error {
  override readonly name = 'BrokenMessageError';
}

/** What carries the events between the applications. Internal until a second one proves it. */
export interface IMessagingBackend {
  /**
   * Opens the queues of the subscribers, and gives the function that sends an event to all of them. A name
   * that is not valid throws. Without a connection, the function waits for one until `close`.
   */
  open(queues: readonly string[]): (event: IntegrationEvent) => Promise<void>;
  /**
   * Handles the messages of a queue, once there is a connection. When `handle` rejects, the message is
   * delivered again later, without a limit, unless it is a `BrokenMessageError`. That one is set apart.
   */
  consume(queue: string, concurrency: number, handle: (delivery: IMessageDelivery) => Promise<void>): void;
  /**
   * Takes no more messages and waits for the running handlers, but not for a connection that is lost.
   * Then it rejects what is still being sent. Nothing may be sent once it is called.
   */
  close(): Promise<void>;
}

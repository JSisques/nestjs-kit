import { currentHandledMessage, runWithMessage, type IEventBus, type IHandledMessage } from '@jsisques/ddd-kit/application';
import { AggregateRoot, type DomainEvent, type ValueObject } from '@jsisques/ddd-kit/domain';

import type { ScopedUnitOfWork } from './scoped-unit-of-work.js';

/** What every stored aggregate has. */
export interface IVersionedModel {
  version: number;
}

/** As the repositories of ddd-kit do, which does not export it: the envelope of an event is readonly for everyone else. */
const stamp = (events: readonly DomainEvent[], handled: IHandledMessage | undefined): void => {
  if (handled === undefined) return;
  for (const event of events) {
    const envelope = event as { -readonly [K in keyof DomainEvent]: DomainEvent[K] };
    envelope.correlationId = handled.context.correlationId;
    if (handled.messageId !== null) envelope.causationId = handled.messageId;
  }
};

/**
 * Runs `store` in the running transaction, or in one of its own, leaves the aggregate at `nextVersion`
 * and publishes its events once the write is committed.
 */
export const writeAggregate = async (
  aggregate: AggregateRoot<ValueObject<unknown, unknown>>,
  nextVersion: number,
  { unitOfWork, eventBus }: { readonly unitOfWork: ScopedUnitOfWork<unknown>; readonly eventBus: IEventBus },
  store: () => Promise<void>,
): Promise<void> => {
  const events = aggregate.peekDomainEvents();
  const handled = currentHandledMessage();
  stamp(events, handled);

  if (!unitOfWork.isRunning) {
    await unitOfWork.run(store);
    AggregateRoot.restoreVersion(aggregate, nextVersion);
    await eventBus.publish(events);
    aggregate.clearDomainEvents(events.length);
    return;
  }

  await store();
  unitOfWork.afterCommit(async () => {
    await (handled === undefined ? eventBus.publish(events) : runWithMessage(handled, () => eventBus.publish(events)));
  });
  AggregateRoot.restoreVersion(aggregate, nextVersion);
  aggregate.clearDomainEvents(events.length);
};

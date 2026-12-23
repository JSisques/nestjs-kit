import { currentHandledMessage, runWithMessage, type IEventBus, type IHandledMessage } from '@jsisques/ddd-kit/application';
import {
  AggregateRoot,
  VersionConflictException,
  type DomainEvent,
  type IDeleteRepository,
  type IWriteRepository,
  type ValueObject,
} from '@jsisques/ddd-kit/domain';
import { storageKey, type IPersistenceMapper } from '@jsisques/ddd-kit/infrastructure';
import { UniqueConstraintViolationException, wrap, type EntityManager } from '@mikro-orm/core';

import type { MikroOrmUnitOfWork } from './mikro-orm-unit-of-work.js';
import { openEntityManager } from './open-entity-manager.js';
import { whereId, type AnyEntity } from './primary-key.js';

/** What every stored aggregate has. */
export interface IVersionedModel {
  version: number;
}

export interface IMikroOrmWriteRepositoryOptions<TAggregate, TModel extends IVersionedModel> {
  readonly em: EntityManager;
  readonly unitOfWork: MikroOrmUnitOfWork;
  readonly eventBus: IEventBus;
  /** Entity of the aggregate: a single primary key, which stores its id, and a plain integer `version`. */
  readonly entity: AnyEntity;
  /** Its model is a plain object: collections are arrays, and references not populated are ids. */
  readonly mapper: IPersistenceMapper<TAggregate, TModel>;
  /** Relations that are part of the aggregate, loaded and stored with it. */
  readonly populate?: readonly string[];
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
 * `IWriteRepository` and `IDeleteRepository` over a MikroORM entity, with the behavior of
 * `InMemoryWriteRepository`: `save` and `delete` reject with `VersionConflictException` an aggregate
 * whose `version` is not the stored one, and the recorded events are published once it is committed.
 *
 * Inside a run of the unit of work, the write joins its transaction and the events are cleared from
 * the aggregate at once. After a run that failed, discard the aggregates it saved and load them again.
 * Outside a run, each write has its own transaction, and a publish that fails leaves the aggregate
 * stored with its events, so that saving it again publishes them again.
 *
 * Two commands that create the same id at the same time: the second one conflicts, and its transaction
 * cannot go on. Saving two new instances with one id in a single run fails with the error of the database.
 */
export class MikroOrmWriteRepository<
  TId extends ValueObject<unknown, unknown>,
  TAggregate extends AggregateRoot<TId>,
  TModel extends IVersionedModel,
>
  implements IWriteRepository<TId, TAggregate>, IDeleteRepository<TId, TAggregate>
{
  constructor(private readonly options: IMikroOrmWriteRepositoryOptions<TAggregate, TModel>) {}

  async findById(id: TId): Promise<TAggregate | null> {
    const row = await this.load(await openEntityManager(this.options.em), id);
    if (row === null) return null;
    const aggregate = this.options.mapper.toDomain(wrap(row).toPOJO() as unknown as TModel);
    AggregateRoot.restoreVersion(aggregate, row.version);
    return aggregate;
  }

  async save(aggregate: TAggregate): Promise<void> {
    const version = aggregate.version + 1;
    await this.write(aggregate, version, async (em) => {
      const model: IVersionedModel = { ...this.options.mapper.toPersistence(aggregate), version };
      if (aggregate.version === 0) em.persist(em.create(this.options.entity, model));
      else em.assign(await this.claim(em, aggregate), model);
      await this.flush(em, aggregate);
    });
  }

  async delete(aggregate: TAggregate): Promise<void> {
    await this.write(aggregate, 0, async (em) => {
      if (aggregate.version === 0) {
        const stored = await this.storedVersion(em, aggregate.id);
        if (stored > 0) throw this.conflict(aggregate, stored);
        return;
      }
      em.remove(await this.claim(em, aggregate));
      await em.flush();
    });
  }

  private async write(aggregate: TAggregate, nextVersion: number, store: (em: EntityManager) => Promise<void>): Promise<void> {
    const { em, unitOfWork, eventBus } = this.options;
    const events = aggregate.peekDomainEvents();
    const handled = currentHandledMessage();
    stamp(events, handled);

    if (!unitOfWork.isRunning) {
      await unitOfWork.run(async () => store(await openEntityManager(em)));
      AggregateRoot.restoreVersion(aggregate, nextVersion);
      await eventBus.publish(events);
      aggregate.clearDomainEvents(events.length);
      return;
    }

    await store(await openEntityManager(em));
    unitOfWork.afterCommit(async () => {
      await (handled === undefined ? eventBus.publish(events) : runWithMessage(handled, () => eventBus.publish(events)));
    });
    AggregateRoot.restoreVersion(aggregate, nextVersion);
    aggregate.clearDomainEvents(events.length);
  }

  /** Takes the row of the aggregate for this transaction, only if it still has its version. */
  private async claim(em: EntityManager, aggregate: TAggregate): Promise<IVersionedModel> {
    const { entity } = this.options;
    const { id, version } = aggregate;
    const claimed = await em.nativeUpdate(entity, { $and: [whereId(em, entity, id), { version }] }, { version: version + 1 });
    const row = claimed === 0 ? null : await this.load(em, id);
    if (row === null) throw this.conflict(aggregate, await this.storedVersion(em, id));
    return row;
  }

  private async flush(em: EntityManager, aggregate: TAggregate): Promise<void> {
    try {
      await em.flush();
    } catch (error) {
      if (aggregate.version > 0 || !(error instanceof UniqueConstraintViolationException)) throw error;
      // The failed insert has aborted this transaction, so another connection reads who has the id.
      const stored = await this.storedVersion(this.options.em.fork({ disableContextResolution: true }), aggregate.id);
      throw stored > 0 ? this.conflict(aggregate, stored) : error;
    }
  }

  private load(em: EntityManager, id: TId): Promise<IVersionedModel | null> {
    const { entity, populate = [] } = this.options;
    return em.findOne(entity, whereId(em, entity, id), { populate: [...populate] as never[] });
  }

  /** 0 when nothing is stored. */
  private async storedVersion(em: EntityManager, id: TId): Promise<number> {
    const { entity } = this.options;
    return (await em.findOne(entity, whereId(em, entity, id), { disableIdentityMap: true }))?.version ?? 0;
  }

  private conflict(aggregate: TAggregate, storedVersion: number): VersionConflictException {
    return new VersionConflictException(storageKey(aggregate.id), storedVersion, aggregate.version);
  }
}

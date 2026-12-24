import type { IEventBus } from '@jsisques/ddd-kit/application';
import {
  AggregateRoot,
  VersionConflictException,
  type IDeleteRepository,
  type IWriteRepository,
  type ValueObject,
} from '@jsisques/ddd-kit/domain';
import { storageKey, type IPersistenceMapper } from '@jsisques/ddd-kit/infrastructure';
import type { EntityManager, ObjectLiteral } from 'typeorm';

import { writeAggregate, type IVersionedModel } from '../shared/write-aggregate.js';
import { assertOwnsChildren } from './assert-owns-children.js';
import { entityOf, toRelations, whereId, type AnyEntity, type IEntity } from './entity.js';
import { toRow } from './to-row.js';
import type { TypeOrmUnitOfWork } from './typeorm-unit-of-work.js';

export interface ITypeOrmWriteRepositoryOptions<TAggregate, TModel extends IVersionedModel> {
  readonly unitOfWork: TypeOrmUnitOfWork;
  readonly eventBus: IEventBus;
  /** Entity of the aggregate: a single primary key, which stores its id, and a plain integer `version`. */
  readonly entity: AnyEntity;
  /** Its model is a plain object: relations that are not loaded are left out. */
  readonly mapper: IPersistenceMapper<TAggregate, TModel>;
  /** Relations that are part of the aggregate, loaded and stored with it. */
  readonly relations?: readonly string[];
}

/**
 * `IWriteRepository` and `IDeleteRepository` over a TypeORM entity, with the behavior of
 * `InMemoryWriteRepository`: `save` and `delete` reject with `VersionConflictException` an aggregate
 * whose `version` is not the stored one, and the recorded events are published once it is committed.
 *
 * Inside a run of the unit of work, the write joins its transaction and the events are cleared from
 * the aggregate at once. After a run that failed, discard the aggregates it saved and load them again.
 * Outside a run, each write has its own transaction, and a publish that fails leaves the aggregate
 * stored with its events, so that saving it again publishes them again.
 */
export class TypeOrmWriteRepository<
  TId extends ValueObject<unknown, unknown>,
  TAggregate extends AggregateRoot<TId>,
  TModel extends IVersionedModel,
>
  implements IWriteRepository<TId, TAggregate>, IDeleteRepository<TId, TAggregate>
{
  constructor(private readonly options: ITypeOrmWriteRepositoryOptions<TAggregate, TModel>) {}

  async findById(id: TId): Promise<TAggregate | null> {
    const manager = this.options.unitOfWork.manager;
    const row = await this.load(manager, entityOf(manager, this.options.entity), id);
    if (row === null) return null;
    const aggregate = this.options.mapper.toDomain(row as unknown as TModel);
    AggregateRoot.restoreVersion(aggregate, row.version);
    return aggregate;
  }

  async save(aggregate: TAggregate): Promise<void> {
    const version = aggregate.version + 1;
    await writeAggregate(aggregate, version, this.options, async () => {
      const manager = this.options.unitOfWork.manager;
      const entity = entityOf(manager, this.options.entity);
      const model: IVersionedModel = { ...this.options.mapper.toPersistence(aggregate), version };
      if (aggregate.version === 0) await this.claimNew(manager, entity, aggregate);
      else await this.claim(manager, entity, aggregate);
      const row = toRow(entity.metadata, model);
      await assertOwnsChildren(manager, entity.metadata, row);
      await manager.save(this.options.entity, row);
    });
  }

  async delete(aggregate: TAggregate): Promise<void> {
    await writeAggregate(aggregate, 0, this.options, async () => {
      const manager = this.options.unitOfWork.manager;
      const entity = entityOf(manager, this.options.entity);
      if (aggregate.version === 0) return this.claimNew(manager, entity, aggregate);
      await this.claim(manager, entity, aggregate);
      const row = await this.load(manager, entity, aggregate.id);
      if (row !== null) await manager.remove(this.options.entity, row);
    });
  }

  /** Takes the row of the aggregate for this transaction, only if it still has its version. */
  private async claim(manager: EntityManager, entity: IEntity, aggregate: TAggregate): Promise<void> {
    const { id, version } = aggregate;
    const { affected } = await manager.update(this.options.entity, { ...whereId(entity, id), version }, { version: version + 1 });
    if (affected !== 1) throw this.conflict(aggregate, await this.storedVersion(manager, entity, id));
  }

  /**
   * Takes an id that nothing is stored under. There is no row to lock yet, so the lock is on the id: a
   * failed insert would abort the transaction, and the version it met could only be read from another connection.
   */
  private async claimNew(manager: EntityManager, entity: IEntity, aggregate: TAggregate): Promise<void> {
    const key = `${entity.metadata.tablePath}:${storageKey(aggregate.id)}`;
    await manager.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
    const stored = await this.storedVersion(manager, entity, aggregate.id);
    if (stored > 0) throw this.conflict(aggregate, stored);
  }

  private load(manager: EntityManager, entity: IEntity, id: TId): Promise<(IVersionedModel & ObjectLiteral) | null> {
    return manager.findOne<IVersionedModel & ObjectLiteral>(this.options.entity, {
      where: whereId(entity, id),
      relations: toRelations(this.options.relations),
    });
  }

  /** 0 when nothing is stored. */
  private async storedVersion(manager: EntityManager, entity: IEntity, id: TId): Promise<number> {
    const row = await manager.findOne<IVersionedModel & ObjectLiteral>(this.options.entity, {
      where: whereId(entity, id),
      loadEagerRelations: false,
    });
    return row?.version ?? 0;
  }

  private conflict(aggregate: TAggregate, storedVersion: number): VersionConflictException {
    return new VersionConflictException(storageKey(aggregate.id), storedVersion, aggregate.version);
  }
}

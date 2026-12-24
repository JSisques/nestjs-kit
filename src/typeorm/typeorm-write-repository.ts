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
import { AggregateTree } from './aggregate-tree.js';
import { entityOf, toRelations, whereId, type AnyEntity, type IEntity } from './entity.js';
import type { TypeOrmUnitOfWork } from './typeorm-unit-of-work.js';

export interface ITypeOrmWriteRepositoryOptions<TAggregate, TModel extends IVersionedModel> {
  readonly unitOfWork: TypeOrmUnitOfWork;
  readonly eventBus: IEventBus;
  /** Entity of the aggregate: a single primary key, which stores its id, and a plain integer `version`. */
  readonly entity: AnyEntity;
  /** Its model is a plain object: relations that are not loaded are left out. */
  readonly mapper: IPersistenceMapper<TAggregate, TModel>;
  /** Relations that are part of the aggregate: loaded, stored and removed with it, whatever their cascades. */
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
    await this.write(aggregate, version, (tree) => tree.save(), () => ({ ...this.options.mapper.toPersistence(aggregate), version }));
  }

  async delete(aggregate: TAggregate): Promise<void> {
    await this.write(aggregate, 0, (tree) => tree.delete(), () => null);
  }

  private async write(
    aggregate: TAggregate,
    nextVersion: number,
    store: (tree: AggregateTree) => Promise<void>,
    toModel: () => IVersionedModel | null,
  ): Promise<void> {
    await writeAggregate(aggregate, nextVersion, this.options, async () => {
      const manager = this.options.unitOfWork.manager;
      const entity = entityOf(manager, this.options.entity);
      const model = toModel();
      await this.claim(manager, entity, aggregate);
      const stored = aggregate.version === 0 ? null : await this.load(manager, entity, aggregate.id, false);
      await store(new AggregateTree(manager, entity.metadata, this.options.relations ?? [], model, stored));
    });
  }

  /**
   * Takes the row of the aggregate for this transaction, only if it still has its version. A new id has no
   * row to lock yet, so the lock is on the id: a failed insert would abort the transaction, and the version
   * it met could only be read from another connection.
   */
  private async claim(manager: EntityManager, entity: IEntity, { id, version }: TAggregate): Promise<void> {
    if (version === 0) {
      const key = `${entity.metadata.tablePath}:${storageKey(id)}`;
      await manager.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
    }
    const row = await manager.findOne<IVersionedModel & ObjectLiteral>(this.options.entity, {
      where: whereId(entity, id),
      loadEagerRelations: false,
      withDeleted: true,
      // That of an UPDATE. Once it waits for another transaction, it reads what that one committed.
      lock: { mode: 'for_no_key_update' },
    });
    const stored = row?.version ?? 0;
    if (stored !== version) throw new VersionConflictException(storageKey(id), stored, version);
  }

  private load(manager: EntityManager, entity: IEntity, id: TId, loadEagerRelations = true): Promise<(IVersionedModel & ObjectLiteral) | null> {
    return manager.findOne<IVersionedModel & ObjectLiteral>(this.options.entity, {
      where: whereId(entity, id),
      relations: toRelations(this.options.relations),
      loadEagerRelations,
    });
  }
}

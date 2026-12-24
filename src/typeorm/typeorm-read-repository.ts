import { PaginatedResult, type Criteria, type IReadRepository } from '@jsisques/ddd-kit/domain';
import { Raw, type ObjectLiteral } from 'typeorm';

import { CriteriaQuery } from './criteria-to-query.js';
import { entityOf, toRelations, whereId, type AnyEntity } from './entity.js';
import type { TypeOrmUnitOfWork } from './typeorm-unit-of-work.js';

export interface ITypeOrmReadRepositoryOptions<TModel extends object, TView> {
  readonly unitOfWork: TypeOrmUnitOfWork;
  /** Entity with a single primary key, which is the id of the view. */
  readonly entity: AnyEntity;
  /** Builds the view from the stored row: relations that are not loaded are left out. */
  readonly toView: (model: TModel) => TView;
  /** Relations to load with each row. */
  readonly relations?: readonly string[];
}

/**
 * `IReadRepository` over a TypeORM entity. The fields of a `Criteria` are the properties of the entity,
 * dotted for the ones inside a relation, embedded or JSON property, and each value must have the type
 * of its column. The results are those of `applyCriteria` of ddd-kit, except that strings sort by the
 * collation of the database, and that the primary key breaks the ties.
 */
export class TypeOrmReadRepository<TId, TModel extends object, TView> implements IReadRepository<TId, TView> {
  constructor(private readonly options: ITypeOrmReadRepositoryOptions<TModel, TView>) {}

  async findById(id: TId): Promise<TView | null> {
    const { unitOfWork, entity, relations, toView } = this.options;
    const manager = unitOfWork.manager;
    const row = await manager.findOne(entity, { where: whereId(entityOf(manager, entity), id), relations: toRelations(relations) });
    return row === null ? null : toView(row as TModel);
  }

  async findByCriteria(criteria: Criteria): Promise<PaginatedResult<TView>> {
    const { unitOfWork, entity } = this.options;
    const manager = unitOfWork.manager;
    const { metadata, primaryKey } = entityOf(manager, entity);
    // The ids come first: a join that filters or sorts must neither cut nor repeat what is loaded.
    const query = manager.createQueryBuilder<ObjectLiteral>(entity, 'root');
    const translated = new CriteriaQuery(query, metadata);
    translated.filter(criteria.filters);

    const { pagination } = criteria;
    const count =
      pagination &&
      (await query
        .clone()
        .select(`count(distinct ${query.escape('root')}.${query.escape(primaryKey.databaseName)})`, 'total')
        .getRawOne<{ total: string }>());

    translated.sort(criteria.sorts, primaryKey);
    if (pagination) query.limit(pagination.pageSize).offset((pagination.page - 1) * pagination.pageSize);
    const ids = (await query.getRawMany<{ id: unknown }>()).map((row) => row.id);
    const items = await this.views(ids);

    if (!pagination) return new PaginatedResult(items, items.length, 1, items.length);
    return new PaginatedResult(items, Number(count?.total), pagination.page, pagination.pageSize);
  }

  /** The views of the rows of `ids`, in that order. */
  private async views(ids: readonly unknown[]): Promise<TView[]> {
    if (ids.length === 0) return [];
    const { unitOfWork, entity, relations, toView } = this.options;
    const manager = unitOfWork.manager;
    const { primaryKey } = entityOf(manager, entity);
    const rows = await manager.find<ObjectLiteral>(entity, {
      // Raw: the ids are already those of the database, and no transformer must run on them.
      where: { [primaryKey.propertyName]: Raw((column) => `${column} = ANY(:ids)`, { ids }) },
      relations: toRelations(relations),
    });
    const byId = new Map(
      rows.map((row) => [String(manager.connection.driver.preparePersistentValue(primaryKey.getEntityValue(row), primaryKey)), row]),
    );
    return ids.flatMap((id) => {
      const row = byId.get(String(id));
      return row === undefined ? [] : [toView(row as TModel)];
    });
  }
}

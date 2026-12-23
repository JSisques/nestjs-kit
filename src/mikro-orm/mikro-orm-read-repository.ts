import { PaginatedResult, type Criteria, type IReadRepository } from '@jsisques/ddd-kit/domain';
import { wrap, type EntityManager } from '@mikro-orm/core';

import { toOrderBy, toWhere } from './criteria-to-query.js';
import { openEntityManager } from './open-entity-manager.js';
import { primaryKeyOf, whereId, type AnyEntity } from './primary-key.js';

export interface IMikroOrmReadRepositoryOptions<TModel extends object, TView> {
  readonly em: EntityManager;
  /** Entity with a single primary key, which is the id of the view. */
  readonly entity: AnyEntity;
  /** Builds the view from the stored row, a plain object: collections are arrays, and references not populated are ids. */
  readonly toView: (model: TModel) => TView;
  /** Relations to load with each row. */
  readonly populate?: readonly string[];
}

/**
 * `IReadRepository` over a MikroORM entity. The fields of a `Criteria` are the properties of the entity,
 * dotted for the ones inside a relation, embeddable or JSON property, and each value must have the type
 * of its column. The results are those of `applyCriteria` of ddd-kit, except that strings, and
 * everything inside a JSON property, sort by the collation of the database, and that the primary key
 * breaks the ties.
 */
export class MikroOrmReadRepository<TId, TModel extends object, TView> implements IReadRepository<TId, TView> {
  constructor(private readonly options: IMikroOrmReadRepositoryOptions<TModel, TView>) {}

  async findById(id: TId): Promise<TView | null> {
    const { entity } = this.options;
    const em = await openEntityManager(this.options.em);
    const row = await em.findOne(entity, whereId(em, entity, id), { populate: this.populate });
    return row === null ? null : this.view(row);
  }

  async findByCriteria(criteria: Criteria): Promise<PaginatedResult<TView>> {
    const { entity } = this.options;
    const em = await openEntityManager(this.options.em);
    const where = toWhere(criteria);
    const options = { populate: this.populate, orderBy: toOrderBy(criteria, primaryKeyOf(em, entity)) };

    if (criteria.pagination === null) {
      const rows = await em.find(entity, where, options);
      return new PaginatedResult(this.views(rows), rows.length, 1, rows.length);
    }
    const { page, pageSize } = criteria.pagination;
    const [rows, total] = await em.findAndCount(entity, where, { ...options, limit: pageSize, offset: (page - 1) * pageSize });
    return new PaginatedResult(this.views(rows), total, page, pageSize);
  }

  private get populate(): never[] {
    return [...(this.options.populate ?? [])] as never[];
  }

  private view(row: object): TView {
    return this.options.toView(wrap(row).toPOJO() as TModel);
  }

  private views(rows: readonly object[]): TView[] {
    return rows.map((row) => this.view(row));
  }
}

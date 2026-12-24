import type { Criteria, IFilter } from '@jsisques/ddd-kit/domain';
import type { EntityMetadata, ObjectLiteral, SelectQueryBuilder } from 'typeorm';

import type { Column } from './entity.js';

/** A column of the root entity or of a joined one, or a value inside a JSON column. */
interface ITarget {
  readonly sql: string;
  readonly column: Column;
  /** Path inside the JSON column; undefined for any other column. */
  readonly json?: readonly string[];
}

const JSON_TYPES: readonly unknown[] = ['json', 'jsonb', 'simple-json'];
const OPERATORS = { gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;

/**
 * The filters and sorts of a `Criteria` on a query of one entity. Only names that are in the metadata reach
 * the SQL text, escaped; values and the keys inside a JSON column are parameters.
 */
export class CriteriaQuery<TEntity extends ObjectLiteral> {
  private readonly joins = new Map<string, string>();
  private parameters = 0;

  constructor(
    private readonly query: SelectQueryBuilder<TEntity>,
    private readonly metadata: EntityMetadata,
  ) {}

  /** With the meaning that `applyCriteria` of ddd-kit gives to them. */
  filter(filters: readonly IFilter[]): void {
    for (const filter of filters) this.query.andWhere(`(${this.condition(filter)})`);
  }

  /**
   * One row for each root row, with its primary key as `id`, sorted with nulls last in both directions;
   * the primary key breaks the ties, so that pages do not overlap.
   */
  sort(sorts: Criteria['sorts'], primaryKey: Column): void {
    const id = this.sql(this.query.alias, primaryKey);
    this.query.select(id, 'id').groupBy(id);
    for (const { field, direction } of sorts) {
      const target = this.target(field);
      const value = target.json ? this.jsonValue(target) : target.sql;
      const order = direction === 'asc' ? 'ASC' : 'DESC';
      // A to-many relation gives several values for one root row: the first of them in this order counts.
      this.query.addOrderBy(`(array_agg(${value} ORDER BY ${value} ${order} NULLS LAST))[1]`, order, 'NULLS LAST');
    }
    this.query.addOrderBy(id, 'ASC');
  }

  private condition({ field, operator, value }: IFilter): string {
    const target = this.target(field);
    switch (operator) {
      case 'eq':
        return this.equals(target, value);
      case 'neq':
        // In SQL a null is not different from a value; for a Criteria it is.
        return `(${this.equals(target, value)}) IS NOT TRUE`;
      case 'in':
        return Array.isArray(value) && value.length > 0
          ? value.map((candidate) => `(${this.equals(target, candidate)})`).join(' OR ')
          : 'FALSE';
      case 'contains': {
        if (typeof value !== 'string') return 'FALSE';
        const pattern = this.parameter(`%${value.replace(/[\\%_]/g, '\\$&')}%`);
        if (!target.json) return `${target.sql} LIKE ${pattern}`;
        const json = this.jsonValue(target);
        return `jsonb_typeof(${json}) = 'string' AND ${json} #>> '{}' LIKE ${pattern}`;
      }
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte': {
        if (value === null || value === undefined) return 'FALSE';
        if (!target.json) return `${target.sql} ${OPERATORS[operator]} ${this.value(target, value)}`;
        if (typeof value !== 'string' && typeof value !== 'number') return 'FALSE';
        const json = this.jsonValue(target);
        const compared = `${this.parameter(JSON.stringify(value))}::jsonb`;
        return `jsonb_typeof(${json}) = jsonb_typeof(${compared}) AND ${json} ${OPERATORS[operator]} ${compared}`;
      }
    }
  }

  private equals(target: ITarget, value: unknown): string {
    if (!target.json) {
      return value === null || value === undefined ? `${target.sql} IS NULL` : `${target.sql} = ${this.value(target, value)}`;
    }
    const json = this.jsonValue(target);
    if (value === null || value === undefined) return `${json} IS NULL`;
    // As in applyCriteria, an object or a date is equal to nothing that JSON holds.
    if (!['string', 'number', 'boolean'].includes(typeof value)) return 'FALSE';
    return `${json} = ${this.parameter(JSON.stringify(value))}::jsonb`;
  }

  /** The value inside a JSON column, where both a missing key and a JSON null are SQL NULL. */
  private jsonValue({ sql, json = [] }: ITarget): string {
    return `nullif(${sql}::jsonb #> ${this.parameter(json)}::text[], 'null'::jsonb)`;
  }

  private value({ column }: ITarget, value: unknown): string {
    return this.parameter(this.query.connection.driver.preparePersistentValue(value, column));
  }

  private parameter(value: unknown): string {
    const name = `criteria${this.parameters++}`;
    this.query.setParameter(name, value);
    return `:${name}`;
  }

  private sql(alias: string, column: Column): string {
    return `${this.query.escape(alias)}.${this.query.escape(column.databaseName)}`;
  }

  /** `origin.country` addresses `country` inside the relation, embedded or JSON property `origin`. */
  private target(field: string): ITarget {
    const unknown = new TypeError(`Unknown field in a Criteria: ${field}`);
    let metadata = this.metadata;
    let alias = this.query.alias;
    let parts = field.split('.');
    for (;;) {
      // Columns of relations that have no property of their own are virtual: their relation is joined.
      const column = metadata.columns.find((candidate) => {
        const path = candidate.propertyPath.split('.');
        return (
          !candidate.isVirtual &&
          path.length <= parts.length &&
          path.every((name, index) => name === parts[index]) &&
          (path.length === parts.length || JSON_TYPES.includes(candidate.type))
        );
      });
      if (column) {
        const sql = this.sql(alias, column);
        const depth = column.propertyPath.split('.').length;
        return JSON_TYPES.includes(column.type) ? { sql, column, json: parts.slice(depth) } : { sql, column };
      }
      const relation = metadata.relations.find((candidate) => {
        const path = candidate.propertyPath.split('.');
        return path.every((name, index) => name === parts[index]);
      });
      if (!relation) throw unknown;
      alias = this.join(alias, relation.propertyPath);
      metadata = relation.inverseEntityMetadata;
      parts = parts.slice(relation.propertyPath.split('.').length);
      // The relation itself stands for the primary key of what it refers to.
      if (parts.length === 0) {
        const [primaryKey, ...rest] = metadata.primaryColumns;
        if (!primaryKey || rest.length > 0) throw unknown;
        return { sql: this.sql(alias, primaryKey), column: primaryKey };
      }
    }
  }

  private join(parent: string, property: string): string {
    const path = `${parent}.${property}`;
    let alias = this.joins.get(path);
    if (alias === undefined) {
      alias = `join${this.joins.size}`;
      this.joins.set(path, alias);
      this.query.leftJoin(path, alias);
    }
    return alias;
  }
}

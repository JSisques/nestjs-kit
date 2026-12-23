import type { Criteria, IFilter } from '@jsisques/ddd-kit/domain';
import { QueryOrder, type FilterQuery, type QueryOrderMap } from '@mikro-orm/core';

/** `origin.country` addresses `country` inside the relation, embeddable or JSON property `origin`. */
const nest = (field: string, value: unknown): object =>
  field.split('.').reduceRight<unknown>((inner, key) => ({ [key]: inner }), value) as object;

const NOTHING = { $in: [] };

const toCondition = ({ field, operator, value }: IFilter): object => {
  switch (operator) {
    case 'eq':
      return nest(field, { $eq: value });
    case 'neq':
      // In SQL a null is not different from a value; for a Criteria it is.
      return value === null ? nest(field, { $ne: null }) : { $or: [nest(field, { $ne: value }), nest(field, null)] };
    case 'in':
      return nest(field, { $in: value });
    case 'contains':
      return nest(field, typeof value === 'string' ? { $like: `%${value.replace(/[\\%_]/g, '\\$&')}%` } : NOTHING);
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte':
      return nest(field, value === null ? NOTHING : { [`$${operator}`]: value });
  }
};

/** The filters of a `Criteria`, with the meaning that `applyCriteria` of ddd-kit gives them. */
export const toWhere = (criteria: Criteria): FilterQuery<object> => ({ $and: criteria.filters.map(toCondition) });

/** Its sorts, with nulls last in both directions; `primaryKey` breaks the ties, so that pages do not overlap. */
export const toOrderBy = (criteria: Criteria, primaryKey: string): QueryOrderMap<object>[] => [
  ...criteria.sorts.map(({ field, direction }) =>
    nest(field, direction === 'asc' ? QueryOrder.ASC_NULLS_LAST : QueryOrder.DESC_NULLS_LAST),
  ),
  { [primaryKey]: QueryOrder.ASC },
];

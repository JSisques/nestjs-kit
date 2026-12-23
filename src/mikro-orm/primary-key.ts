import { ValueObject } from '@jsisques/ddd-kit/domain';
import type { EntityManager, EntityName, FilterQuery } from '@mikro-orm/core';

/** Any entity: the type of MikroORM is invariant, so `EntityName<object>` accepts none. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyEntity = EntityName<any>;

/** Name of the property that holds the primary key of `entity`. */
export const primaryKeyOf = (em: EntityManager, entity: AnyEntity): string => {
  const [name, ...rest] = em.getMetadata().get(entity).primaryKeys;
  if (name === undefined || rest.length > 0) throw new TypeError('A repository needs an entity with a single primary key');
  return name;
};

/** Filter for the row of `id`: a value object is stored as its primitives. */
export const whereId = (em: EntityManager, entity: AnyEntity, id: unknown): FilterQuery<object> => ({
  [primaryKeyOf(em, entity)]: id instanceof ValueObject ? id.toPrimitives() : id,
});

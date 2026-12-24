import { ValueObject } from '@jsisques/ddd-kit/domain';
import type { EntityManager, EntityMetadata, EntityTarget, FindOptionsRelations, ObjectLiteral } from 'typeorm';

/** TypeORM does not export the class of a column. */
export type Column = EntityMetadata['columns'][number];

/** Any entity: a class, an `EntitySchema` or a name. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyEntity = EntityTarget<any>;

export interface IEntity {
  readonly metadata: EntityMetadata;
  readonly primaryKey: Column;
}

export const entityOf = (manager: EntityManager, entity: AnyEntity): IEntity => {
  const metadata = manager.connection.getMetadata(entity);
  const [primaryKey, ...rest] = metadata.primaryColumns;
  if (primaryKey === undefined || rest.length > 0) throw new TypeError('A repository needs an entity with a single primary key');
  return { metadata, primaryKey };
};

/** Condition for the row of `id`: a value object is stored as its primitives. */
export const whereId = ({ primaryKey }: IEntity, id: unknown): ObjectLiteral =>
  primaryKey.createValueMap(id instanceof ValueObject ? id.toPrimitives() : id);

/** `['lines.parts']` as TypeORM takes it: `{ lines: { parts: true } }`. */
export const toRelations = (paths: readonly string[] = []): FindOptionsRelations<ObjectLiteral> => {
  const relations: Record<string, unknown> = {};
  for (const path of paths) {
    path.split('.').reduce<Record<string, unknown>>((level, name) => {
      if (typeof level[name] !== 'object') level[name] = {};
      return level[name] as Record<string, unknown>;
    }, relations);
  }
  return relations as FindOptionsRelations<ObjectLiteral>;
};

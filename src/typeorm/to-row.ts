import type { EntityMetadata, ObjectLiteral } from 'typeorm';

type Embedded = EntityMetadata['embeddeds'][number];

/** Of the same class, which tells TypeORM the entity in a table inheritance. */
export const copy = (value: object): ObjectLiteral => Object.assign(Object.create(Object.getPrototypeOf(value) as object), value) as ObjectLiteral;

/** `value` with every column of the embedded object, so that none keeps what was stored before. */
const whole = (embedded: Embedded, value: ObjectLiteral | null): ObjectLiteral => {
  const result = value === null ? {} : copy(value);
  for (const column of embedded.columns) if (!column.relationMetadata) result[column.propertyName] ??= null;
  for (const relation of embedded.relations.filter(({ isOwning }) => isOwning)) {
    const given = [relation, ...relation.joinColumns].some(({ propertyName }) => result[propertyName] !== undefined);
    if (!given) result[relation.propertyName] = null;
  }
  for (const inner of embedded.embeddeds) result[inner.propertyName] = whole(inner, (result[inner.propertyName] ?? null) as ObjectLiteral | null);
  return result;
};

/**
 * A copy of the model for `save`, which writes into what it is given and takes a missing property for one
 * that keeps its value: an embedded object that is present is completed with nulls.
 */
export const toRow = (metadata: EntityMetadata, model: object): ObjectLiteral => {
  const row = copy(model);
  for (const embedded of metadata.embeddeds) {
    const value = row[embedded.propertyName] as ObjectLiteral | null | undefined;
    if (value !== undefined) row[embedded.propertyName] = whole(embedded, value);
  }
  for (const relation of metadata.relations) {
    const related: unknown = row[relation.propertyName];
    const next = (item: unknown): unknown =>
      typeof item === 'object' && item !== null ? toRow(relation.inverseEntityMetadata, item) : item;
    if (related !== undefined) row[relation.propertyName] = Array.isArray(related) ? related.map(next) : next(related);
  }
  return row;
};

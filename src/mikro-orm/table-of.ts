import type { EntityManager } from '@mikro-orm/core';

import type { AnyEntity } from './primary-key.js';

/** Quoted name of the table of `entity`, in the schema that MikroORM is configured with, for raw SQL. */
export const tableOf = (em: EntityManager, entity: AnyEntity): string => {
  const { tableName } = em.getMetadata().get(entity);
  const schema = em.schema ?? em.config.get('schema');
  return em.getPlatform().quoteIdentifier(schema === undefined ? tableName : `${schema}.${tableName}`);
};

import type { EntityManager } from '@mikro-orm/core';

import type { AnyEntity } from './primary-key.js';

/**
 * Quoted name of the table of `entity` for raw SQL, in the schema that MikroORM is configured with.
 * Without one, it is left to the `search_path` of the connection, as MikroORM does.
 */
export const tableOf = (em: EntityManager, entity: AnyEntity): string => {
  const { tableName } = em.getMetadata().get(entity);
  const schema = em.schema ?? em.config.getSchema(true);
  return em.getPlatform().quoteIdentifier(schema === undefined ? tableName : `${schema}.${tableName}`);
};

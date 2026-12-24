import type { EntityManager, QueryResult } from '@mikro-orm/core';
import type { EntityManager as SqlEntityManager } from '@mikro-orm/postgresql';

import type { ISqlSession } from '../shared/sql-session.js';
import type { AnyEntity } from './primary-key.js';
import { tableOf } from './table-of.js';

export const mikroOrmSession = (em: EntityManager, entity: AnyEntity): ISqlSession => ({
  query: <TRow>(sql: string, params: readonly unknown[]) => (em as SqlEntityManager).execute<TRow[]>(sql, [...params]),
  affectedRows: async (sql, params) => (await (em as SqlEntityManager).execute<QueryResult>(sql, [...params], 'run')).affectedRows,
  table: () => tableOf(em, entity),
});

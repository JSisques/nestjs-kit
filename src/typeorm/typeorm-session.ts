import type { ISqlSession } from '../shared/sql-session.js';
import type { AnyEntity } from './entity.js';
import type { TypeOrmUnitOfWork } from './typeorm-unit-of-work.js';

export const typeOrmSession = (unitOfWork: TypeOrmUnitOfWork, entity: AnyEntity): ISqlSession => {
  // `EntityManager.query` answers an UPDATE or a DELETE with `[rows, count]`, so this asks its query runner.
  const run = async (sql: string, params: readonly unknown[]) => {
    const { manager } = unitOfWork;
    // Outside a run, a runner of its own for each statement.
    const runner = manager.queryRunner ?? manager.connection.createQueryRunner();
    let position = 0;
    try {
      return await runner.query(
        sql.replaceAll('?', () => `$${++position}`),
        [...params],
        true,
      );
    } finally {
      if (runner !== manager.queryRunner) await runner.release();
    }
  };

  return {
    query: async <TRow>(sql: string, params: readonly unknown[]) => (await run(sql, params)).records as TRow[],
    affectedRows: async (sql, params) => (await run(sql, params)).affected ?? 0,
    table: () => {
      const { connection } = unitOfWork.manager;
      const { schema, tableName } = connection.getMetadata(entity);
      return (schema ? [schema, tableName] : [tableName]).map((name) => connection.driver.escape(name)).join('.');
    },
  };
};

import { MikroORM, type Options } from '@mikro-orm/postgresql';

/**
 * Applies the pending migrations of the application and closes the connection, also when it rejects.
 * Run it before the application starts. It needs `@mikro-orm/migrations`, with its `Migrator` in `extensions`.
 */
export const runMigrations = async (options: Options): Promise<void> => {
  const orm = await MikroORM.init(options);
  try {
    await orm.migrator.up();
  } finally {
    await orm.close();
  }
};

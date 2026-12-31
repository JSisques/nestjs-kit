import { Utils } from '@mikro-orm/core';
import { MikroORM, type Options } from '@mikro-orm/postgresql';

/** `pg` waits for ever by default, and a deployment would hang on a database that accepts the connection and never answers. */
const CONNECTION_TIMEOUT_MS = 5_000;

// `driverOptions` can also be a Kysely client, a dialect or a function, which connect in their own way.
const withConnectionTimeout = ({ driverOptions = {}, ...options }: Options): Options => ({
  ...options,
  driverOptions: Utils.isPlainObject(driverOptions) ? { connectionTimeoutMillis: CONNECTION_TIMEOUT_MS, ...driverOptions } : driverOptions,
});

/**
 * Applies the pending migrations of the application and closes the connection, also when it rejects.
 * Run it before the application starts. It needs `@mikro-orm/migrations`, with its `Migrator` in `extensions`.
 */
export const runMigrations = async (options: Options): Promise<void> => {
  const orm = await MikroORM.init(withConnectionTimeout(options));
  try {
    await orm.migrator.up();
  } finally {
    await orm.close();
  }
};

import { createServer, type AddressInfo, type Socket } from 'node:net';

import { Migration, Migrator } from '@mikro-orm/migrations';
import { defineConfig, MikroORM } from '@mikro-orm/postgresql';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';

import { runMigrations } from './index.js';

class CreateOrders extends Migration {
  override up() {
    this.addSql('create table orders (id int primary key)');
  }
}

class AddTotal extends Migration {
  override up() {
    this.addSql('alter table orders add column total int');
  }
}

class CreateEmails extends Migration {
  override up() {
    this.addSql('create table emails (id int primary key)');
  }
}

class Broken extends Migration {
  override up() {
    this.addSql('alter table missing add column total int');
  }
}

let container: StartedPostgreSqlContainer;
// Its own connections, to look at the database from outside.
let observer: MikroORM;

const options = (tableName: string, ...migrations: (new (...args: ConstructorParameters<typeof Migration>) => Migration)[]) =>
  defineConfig({
    clientUrl: container.getConnectionUri(),
    driverOptions: { application_name: 'migrate' },
    extensions: [Migrator],
    discovery: { warnWhenNoEntities: false },
    migrations: { tableName, snapshot: false, migrationsList: migrations.map((migration) => ({ name: migration.name, class: migration })) },
  });

const query = <T>(sql: string) => observer.em.fork().getConnection().execute<T[]>(sql);
const tables = async () =>
  (await query<{ name: string }>(`select table_name as name from information_schema.tables where table_schema = 'public' order by 1`)).map(({ name }) => name);
const history = async (table: string) => (await query<{ name: string }>(`select name from ${table} order by id`)).map(({ name }) => name);
// PostgreSQL takes a moment to forget a closed connection, and an open one stays idle in the pool for longer.
const expectNoConnections = () =>
  expect.poll(() => query(`select pid from pg_stat_activity where application_name = 'migrate'`), { timeout: 3000 }).toStrictEqual([]);

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18-alpine').start();
  observer = await MikroORM.init({ clientUrl: container.getConnectionUri(), discovery: { warnWhenNoEntities: false } });
}, 300_000);

afterAll(async () => {
  await observer?.close(true);
  await container?.stop();
});

beforeEach(async () => {
  await query('drop schema public cascade; create schema public');
});

it('should apply only the pending migrations, and close the connection', async () => {
  await runMigrations(options('api_migrations', CreateOrders));
  await runMigrations(options('api_migrations', CreateOrders, AddTotal));

  expect(await history('api_migrations')).toStrictEqual(['CreateOrders', 'AddTotal']);
  expect(await query('select id, total from orders')).toStrictEqual([]);
  await expectNoConnections();
});

it('should do nothing without pending migrations', async () => {
  await runMigrations(options('api_migrations', CreateOrders));
  await query('insert into orders values (1)');

  await runMigrations(options('api_migrations', CreateOrders));

  expect(await history('api_migrations')).toStrictEqual(['CreateOrders']);
  expect(await query('select id from orders')).toStrictEqual([{ id: 1 }]);
});

it('should reject when a migration fails, and close the connection', async () => {
  await expect(runMigrations(options('api_migrations', Broken))).rejects.toThrow(/"missing" does not exist/);

  expect(await history('api_migrations')).toStrictEqual([]);
  await expectNoConnections();
});

it('should reject when nothing listens', async () => {
  // Nothing listens on port 1.
  await expect(runMigrations({ ...options('api_migrations', CreateOrders), clientUrl: 'postgres://127.0.0.1:1/orders' })).rejects.toThrow(/ECONNREFUSED/);
});

it.each([
  ['by default', {}, 15_000],
  ['within the timeout of the application', { connectionTimeoutMillis: 100 }, 4_000],
])('should reject when the database accepts the connection and never answers, %s', { timeout: 20_000 }, async (_name, driverOptions, limit) => {
  const sockets: Socket[] = [];
  const silent = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  const clientUrl = `postgres://127.0.0.1:${(silent.address() as AddressInfo).port}/orders`;
  const hangs = new Promise((resolve) => setTimeout(resolve, limit, 'still waiting').unref());

  try {
    const run = runMigrations({ ...options('api_migrations', CreateOrders), clientUrl, driverOptions });
    await expect(Promise.race([run, hangs])).rejects.toThrow(/timeout/i);
  } finally {
    for (const socket of sockets) socket.destroy();
    silent.close();
  }
});

it.each(['api first', 'worker first'])('should migrate one database for two applications with their own history, %s', async (order) => {
  const runs = [() => runMigrations(options('api_migrations', CreateOrders)), () => runMigrations(options('worker_migrations', CreateEmails))];
  if (order === 'worker first') runs.reverse();

  for (const run of runs) await run();

  expect(await tables()).toStrictEqual(['api_migrations', 'emails', 'orders', 'worker_migrations']);
  expect(await history('api_migrations')).toStrictEqual(['CreateOrders']);
  expect(await history('worker_migrations')).toStrictEqual(['CreateEmails']);
});

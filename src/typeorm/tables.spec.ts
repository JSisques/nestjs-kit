import 'reflect-metadata';

import { MikroORM } from '@mikro-orm/core';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, expect, it } from 'vitest';

import * as mikroOrm from '../mikro-orm/index.js';
import * as typeOrm from './index.js';

let container: StartedPostgreSqlContainer;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18-alpine').start();
}, 300_000);

afterAll(async () => {
  await container?.stop();
});

it('should create the tables of /mikro-orm, and leave nothing for another migration', async () => {
  const url = container.getConnectionUri();
  const mikro = await MikroORM.init({
    driver: PostgreSqlDriver,
    clientUrl: url,
    schema: 'mikro',
    entities: [mikroOrm.OutboxMessageEntity, mikroOrm.InboxMessageEntity, mikroOrm.DeadLetterMessageEntity, mikroOrm.StoredEventEntity],
  });
  await mikro.schema.create();
  await mikro.close(true);
  const dataSource = await new DataSource({
    type: 'postgres',
    url,
    schema: 'typed',
    entities: [typeOrm.OutboxMessageEntity, typeOrm.InboxMessageEntity, typeOrm.DeadLetterMessageEntity, typeOrm.StoredEventEntity],
  }).initialize();
  try {
    await dataSource.query('create schema typed');
    await dataSource.synchronize();

    const read = async (schema: string) => {
      const rows = async (sql: string) =>
        JSON.parse(JSON.stringify(await dataSource.query<object[]>(sql, [schema])).replaceAll(`${schema}.`, '')) as object[];
      return {
        columns: await rows(
          `select table_name, column_name, data_type, udt_name, is_nullable, column_default, is_identity, datetime_precision
          from information_schema.columns where table_schema = $1 order by table_name, column_name`,
        ),
        constraints: await rows(
          `select c.table_name, c.constraint_name, c.constraint_type, k.column_name
          from information_schema.table_constraints c
          join information_schema.key_column_usage k using (constraint_schema, constraint_name)
          where c.table_schema = $1 order by 1, 2, 4`,
        ),
        indexes: await rows(`select tablename, indexname, indexdef from pg_indexes where schemaname = $1 order by 1, 2`),
      };
    };
    const expected = await read('mikro');

    expect(expected.columns).toHaveLength(22);
    expect(await read('typed')).toStrictEqual(expected);
    expect((await dataSource.driver.createSchemaBuilder().log()).upQueries).toStrictEqual([]);
  } finally {
    await dataSource.destroy();
  }
}, 60_000);

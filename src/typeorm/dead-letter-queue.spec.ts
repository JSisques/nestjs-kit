import 'reflect-metadata';

import { generateIntegrationEvent, type IDeadLetterQueue } from '@jsisques/ddd-kit/application';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { DataSource, type DataSourceOptions } from 'typeorm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  DEAD_LETTER_QUEUE,
  DeadLetterMessageEntity,
  TypeOrmPersistenceModule,
  TypeOrmUnitOfWork,
  UNIT_OF_WORK,
} from './index.js';

let container: StartedPostgreSqlContainer;
// A second DataSource, with its own connections: it only sees what is committed.
let observer: DataSource;
const apps: { close(): Promise<void> }[] = [];

const options = (): DataSourceOptions => ({ type: 'postgres', url: container.getConnectionUri(), entities: [DeadLetterMessageEntity] });

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:18-alpine').start();
  observer = await new DataSource({ ...options(), synchronize: true }).initialize();
}, 300_000);

afterAll(async () => {
  await observer?.destroy();
  await container?.stop();
});

beforeEach(async () => {
  await observer.manager.clear(DeadLetterMessageEntity);
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

const start = async () => {
  const app = await Test.createTestingModule({
    imports: [TypeOrmModule.forRoot(options()), TypeOrmPersistenceModule.forRoot()],
  }).compile();
  apps.push(app);
  await app.init();
  return {
    queue: app.get<IDeadLetterQueue>(DEAD_LETTER_QUEUE),
    unitOfWork: app.get<TypeOrmUnitOfWork>(UNIT_OF_WORK),
  };
};

const event = (n: number, payload: unknown = { n }) =>
  generateIntegrationEvent({ name: 'order.placed', occurredAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)), payload });

describe('TypeOrmDeadLetterQueue', () => {
  it('should give back every field of an entry, with its dates and its ? $1 and U+0000', async () => {
    const { queue } = await start();
    const message = event(1, { z: 'nul \u0000', a: "? $1 '" });
    const lastError = new TypeError('broken \u0000 ?');
    const before = Date.now();

    await queue.record({ event: message, lastError, attempts: 3 });

    const [entry, ...rest] = await queue.readAll();
    expect(rest).toStrictEqual([]);
    expect(entry?.event).toStrictEqual(message);
    expect(entry?.lastError).toStrictEqual({ name: 'TypeError', message: 'broken \u0000 ?', stack: lastError.stack });
    expect(entry?.attempts).toBe(3);
    expect(entry?.recordedAt).toBeInstanceOf(Date);
    expect(Math.abs((entry?.recordedAt.getTime() ?? 0) - before)).toBeLessThan(5_000);
  });

  it('should read in record order, and remove one entry', async () => {
    const { queue } = await start();
    for (let n = 0; n < 3; n += 1) await queue.record({ event: event(n), lastError: 'failed', attempts: 1 });
    const numbers = async () => (await queue.readAll()).map((entry) => (entry.event.payload as { n: number }).n);

    await queue.remove((await queue.readAll())[1]?.id ?? '');

    expect(await numbers()).toStrictEqual([0, 2]);
  });

  it('should join the running transaction', async () => {
    const { queue, unitOfWork } = await start();

    await expect(
      unitOfWork.run(async () => {
        await queue.record({ event: event(1), lastError: 'x', attempts: 1 });
        expect(await observer.manager.count(DeadLetterMessageEntity)).toBe(0);
        expect(await queue.readAll()).toHaveLength(1);
        throw new Error('failed');
      }),
    ).rejects.toThrow('failed');

    expect(await queue.readAll()).toStrictEqual([]);
  });
});

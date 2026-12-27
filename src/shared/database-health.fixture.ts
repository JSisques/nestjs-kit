import 'reflect-metadata';

import { once } from 'node:events';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

import type { INestApplication, ModuleMetadata, Provider } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { HealthModule } from '../health/index.js';

type Imports = NonNullable<ModuleMetadata['imports']>;

export interface IDatabaseHealthSuite {
  /** The module of the library: the default connection, or one called `name`. */
  connection(url: string, name?: string): Imports[number];
  persistence(options?: { health?: boolean | { name?: string } }): Imports[number];
  /** The exported class, as an application lists it. */
  readonly indicator: Provider;
  /** The exported class over the connection called `connection`, with its own name. */
  named(connection: string, name: string): Provider;
}

/** Stands between the application and PostgreSQL. */
const startProxy = async (target: { host: string; port: number }) => {
  let mode: 'forward' | 'refuse' | 'silent' = 'forward';
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on('error', () => {}).on('close', () => sockets.delete(socket));
    return socket;
  };
  const server = createServer((client) => {
    track(client);
    if (mode === 'refuse') client.destroy();
    if (mode !== 'forward') return;
    const upstream = track(connect(target));
    client.pipe(upstream).pipe(client);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const cut = (next: typeof mode) => {
    mode = next;
    for (const socket of sockets) socket.destroy();
  };
  return {
    port: (server.address() as AddressInfo).port,
    cut,
    close: () => {
      cut('refuse');
      server.close();
    },
  };
};

/** What `/health` answers for the indicator of a persistence module, which is the same in every adapter. */
export function describeDatabaseHealth({ connection, persistence, indicator, named }: IDatabaseHealthSuite): void {
  describe('health indicator', () => {
    let container: StartedPostgreSqlContainer;
    const closing: (() => unknown)[] = [];

    beforeAll(async () => {
      container = await new PostgreSqlContainer('postgres:18-alpine').start();
    }, 300_000);

    afterAll(async () => {
      await container?.stop();
    });

    // The last one first: a proxy closes before the application that waits for it.
    afterEach(async () => {
      for (const close of closing.splice(0).reverse()) await close();
    });

    const openProxy = async () => {
      const proxy = await startProxy({ host: container.getHost(), port: container.getPort() });
      const url = new URL(container.getConnectionUri());
      url.hostname = '127.0.0.1';
      url.port = String(proxy.port);
      return { ...proxy, url: url.href };
    };

    const start = async (imports: Imports, providers: Provider[] = []): Promise<INestApplication> => {
      const app = (await Test.createTestingModule({ imports, providers }).compile()).createNestApplication({ logger: false });
      closing.push(() => app.close());
      await app.listen(0, '127.0.0.1');
      return app;
    };

    const ready = async (app: INestApplication) => {
      const response = await fetch(`${await app.getUrl()}/health/ready`);
      return [response.status, ((await response.json()) as { indicators: unknown }).indicators];
    };

    const up = { status: 'healthy' };
    const down = { status: 'unhealthy' };

    it.each(['refuse', 'silent'] as const)('should follow a database that starts to %s its connections, and its return', async (mode) => {
      const proxy = await openProxy();
      const app = await start([connection(proxy.url), persistence({ health: true }), HealthModule.forRoot({ timeoutMs: 1_000 })]);
      closing.push(proxy.close);

      expect(await ready(app)).toStrictEqual([200, { database: up }]);
      proxy.cut(mode);
      expect(await ready(app)).toStrictEqual([503, { database: down }]);
      proxy.cut('forward');
      expect(await ready(app)).toStrictEqual([200, { database: up }]);
    });

    it.each([undefined, {}, { health: false }])('should add no indicator with the options %j', async (options) => {
      const app = await start([connection(container.getConnectionUri()), persistence(options), HealthModule.forRoot()]);

      expect(await ready(app)).toStrictEqual([200, {}]);
    });

    it('should tell two databases apart by their names', async () => {
      const proxy = await openProxy();
      const app = await start(
        [
          connection(container.getConnectionUri()),
          connection(proxy.url, 'audit'),
          persistence({ health: { name: 'orders-db' } }),
          HealthModule.forRoot({ timeoutMs: 1_000 }),
        ],
        [named('audit', 'audit-db')],
      );
      closing.push(proxy.close);

      expect(await ready(app)).toStrictEqual([200, { 'orders-db': up, 'audit-db': up }]);
      proxy.cut('refuse');
      expect(await ready(app)).toStrictEqual([503, { 'orders-db': up, 'audit-db': down }]);
    });

    it('should serve the class that an application lists in its own providers', async () => {
      const app = await start([connection(container.getConnectionUri()), HealthModule.forRoot()], [indicator]);

      expect(await ready(app)).toStrictEqual([200, { database: up }]);
    });

    it('should start without HealthModule', async () => {
      const app = await start([connection(container.getConnectionUri()), persistence({ health: true })]);

      expect((await fetch(`${await app.getUrl()}/health/ready`)).status).toBe(404);
    });
  });
}

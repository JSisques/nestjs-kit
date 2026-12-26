import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';

import { status as GrpcStatus } from '@grpc/grpc-js';
import type { ILogger, LogLevel } from '@jsisques/ddd-kit/application';
import { UnauthenticatedException } from '@jsisques/ddd-kit/transport';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContextModule } from '../context/index.js';
import { create, LoggerModule as GrpcLoggerModule, notesClient } from '../grpc/testing.fixture.js';
import { LOGGER, RateLimitModule, type IRateLimitOptions, type IRateLimitRequest } from './index.js';

let container: StartedRedisContainer;
let redis: Redis;
const apps: INestApplication[] = [];
const proxies: Proxy[] = [];

beforeAll(async () => {
  container = await new RedisContainer('redis:8-alpine').start();
  redis = new Redis(container.getMappedPort(6379), container.getHost());
}, 300_000);

afterAll(async () => {
  redis?.disconnect();
  await container?.stop();
}, 60_000);

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  await redis.flushall();
  // Where ioredis writes the errors that nothing listens to.
  consoleError = vi.spyOn(console, 'error');
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(proxies.splice(0).map((proxy) => proxy.close()));
  expect(consoleError).not.toHaveBeenCalled();
  consoleError.mockRestore();
});

/** Between the application and Redis, to cut the connection and bring it back. */
class Proxy {
  private readonly sockets = new Set<Socket>();
  private readonly server: Server;
  private up = false;
  private frozen = false;
  private constructor() {
    this.server = createServer((socket) => {
      socket.on('error', () => {});
      if (!this.up) return void socket.destroy();
      const redis = connect(container.getMappedPort(6379), container.getHost());
      redis.on('error', () => socket.destroy());
      socket.on('close', () => redis.destroy());
      redis.on('close', () => socket.destroy());
      socket.on('data', (data) => this.frozen || redis.write(data));
      redis.pipe(socket);
      this.sockets.add(socket);
    });
  }

  static async start(): Promise<Proxy> {
    const proxy = new Proxy();
    await new Promise<void>((resolve) => proxy.server.listen(0, '127.0.0.1', resolve));
    proxies.push(proxy);
    return proxy;
  }

  get connection() {
    return { host: '127.0.0.1', port: (this.server.address() as AddressInfo).port, retryStrategy: () => 100 };
  }

  restore(): this {
    this.up = true;
    return this;
  }

  /** Takes what the application sends and answers nothing, with the connections open. */
  freeze(): void {
    this.frozen = true;
  }

  cut(): void {
    this.up = false;
    this.frozen = false;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }

  async close(): Promise<void> {
    this.cut();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

class Entries implements ILogger {
  readonly all: { level: LogLevel; message: string; fields: Readonly<Record<string, unknown>> | undefined }[] = [];

  log(level: LogLevel, message: string, fields?: Readonly<Record<string, unknown>>): void {
    this.all.push({ level, message, fields });
  }

  of(message: string) {
    return this.all.filter((entry) => entry.message === message);
  }
}

const start = async (adapter: () => ExpressAdapter | FastifyAdapter, options: Partial<IRateLimitOptions> = {}) => {
  const logger = new Entries();

  @Global()
  @Module({ providers: [{ provide: LOGGER, useValue: logger }], exports: [LOGGER] })
  class LoggerModule {}

  const connection = { host: container.getHost(), port: container.getMappedPort(6379) };
  const byHeader = (request: IRateLimitRequest) => request.headers['x-client'] as string | undefined;
  @Module({ imports: [LoggerModule, RateLimitModule.forRoot({ limit: 2, windowMs: 60_000, redis: connection, key: byHeader, ...options })] })
  class AppModule {}

  const app = await NestFactory.create(AppModule, adapter(), { logger: false, abortOnError: false });
  apps.push(app);
  await app.listen(0, '127.0.0.1');
  const url = await app.getUrl();
  // No route: 404 while the client is under the limit.
  const send = async (client?: string) => {
    const response = await fetch(url, client ? { headers: { 'x-client': client } } : {});
    await response.text();
    return response.status;
  };
  const close = async () => {
    apps.splice(apps.indexOf(app), 1);
    await app.close();
  };
  return { logger, send, close };
};

/** The application counts in Redis: seen with other clients, whose counts are removed. */
const connected = async ({ send }: { send(client: string): Promise<number> }) => {
  const before = await redis.keys('*');
  await vi.waitFor(
    async () => {
      await send(randomUUID());
      const added = (await redis.keys('*')).filter((key) => !before.includes(key));
      expect(added).toHaveLength(1);
      await redis.del(added);
    },
    { timeout: 5_000 },
  );
};

const wrongOrClient = ({ headers }: IRateLimitRequest) => {
  if (headers['x-client'] === 'wrong') throw new UnauthenticatedException();
  return headers['x-client'] as string | undefined;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const elapsed = async (work: () => Promise<unknown>): Promise<number> => {
  const from = Date.now();
  await work();
  return Date.now() - from;
};

describe.each([
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
])('RateLimitModule with Redis on %s', (_name, adapter) => {
  it('should share the count between two applications, in a key that expires', async () => {
    const redisOptions = { host: container.getHost(), port: container.getMappedPort(6379), keyPrefix: 'shop:' };
    const first = await start(adapter, { redis: redisOptions });
    const second = await start(adapter, { redis: redisOptions });
    await connected(first);
    await connected(second);

    expect([await first.send(), await second.send(), await first.send(), await second.send()]).toStrictEqual([404, 404, 429, 429]);
    const keys = await redis.keys('*');
    expect(keys).toStrictEqual([expect.stringMatching(/^shop:[0-9a-f]{64}$/)]);
    expect(await redis.pttl(keys[0]!)).toBeGreaterThan(55_000);
    expect(await redis.pttl(keys[0]!)).toBeLessThanOrEqual(60_000);
  });

  it('should share the count of gRPC with the HTTP of another application', async () => {
    const connection = { host: container.getHost(), port: container.getMappedPort(6379) };
    @Module({ imports: [ContextModule, GrpcLoggerModule, RateLimitModule.forRoot({ limit: 2, windowMs: 60_000, redis: connection })] })
    class GrpcAppModule {}
    const http = await start(adapter);
    await connected(http);
    const { app, port } = await create(GrpcAppModule, { adapter });
    apps.push(app);
    await app.startAllMicroservices();
    const api = notesClient(port);
    // No handler: UNIMPLEMENTED while the client is under the limit.
    const call = async () => (await api.unary().done).status.code;
    await connected({ send: call });

    expect([await call(), await http.send(), await call(), await http.send()]).toStrictEqual([
      GrpcStatus.UNIMPLEMENTED,
      404,
      GrpcStatus.RESOURCE_EXHAUSTED,
      429,
    ]);
    api.close();
  });

  it('should share the count of invalid credentials between two applications', async () => {
    const first = await start(adapter, { key: wrongOrClient });
    const second = await start(adapter, { key: wrongOrClient });
    await connected(first);
    await connected(second);

    expect([await first.send('wrong'), await second.send('wrong'), await first.send('user-1')]).toStrictEqual([404, 404, 429]);
  });

  it('should refuse invalid credentials and log once while Redis takes no writes', async () => {
    const app = await start(adapter, { key: wrongOrClient });
    await connected(app);
    await redis.config('SET', 'maxmemory', '1');
    try {
      expect([await app.send('wrong'), await app.send('wrong'), await app.send('user-1')]).toStrictEqual([404, 404, 429]);
      expect(app.logger.of('Redis error')).toHaveLength(1);
    } finally {
      await redis.config('SET', 'maxmemory', '0');
    }
  });

  it('should let the client send again when the key expires', async () => {
    const { send } = await start(adapter, { limit: 1, windowMs: 500 });
    await connected({ send });
    expect([await send(), await send()]).toStrictEqual([404, 429]);

    await sleep(600);

    expect(await redis.keys('*')).toStrictEqual([]);
    expect(await send()).toBe(404);
    expect(await redis.keys('*')).toHaveLength(1);
  });

  it('should start and count in memory while Redis is down, and close', async () => {
    const proxy = await Proxy.start();
    const { send, close, logger } = await start(adapter, { redis: proxy.connection });
    await sleep(400);

    expect([await send(), await send(), await send()]).toStrictEqual([404, 404, 429]);
    expect(logger.of('Redis error')).toMatchObject([{ level: 'warn' }]);
    expect(await elapsed(close)).toBeLessThan(2_000);
  });

  it('should count in memory during an outage, log it once, and share the count after it', async () => {
    const proxy = (await Proxy.start()).restore();
    const { send, logger } = await start(adapter, { redis: proxy.connection });
    await connected({ send });
    expect(await send()).toBe(404);
    expect(logger.of('Redis error')).toStrictEqual([]);

    proxy.cut();
    await sleep(400);
    expect([await send(), await send(), await send()]).toStrictEqual([404, 404, 429]);
    expect(logger.of('Redis error')).toHaveLength(1);

    proxy.restore();
    await connected({ send });
    // The one of before the outage and this one: the count of Redis again.
    expect([await send(), await send()]).toStrictEqual([404, 429]);

    proxy.cut();
    await sleep(400);
    await send();
    expect(logger.of('Redis error')).toHaveLength(2);
  });

  it('should answer in bounded time while Redis is frozen, log it once, and close', async () => {
    const proxy = (await Proxy.start()).restore();
    const { send, close, logger } = await start(adapter, { redis: proxy.connection });
    await connected({ send });
    await send();

    proxy.freeze();
    const statuses: number[] = [];
    expect(await elapsed(async () => statuses.push(await send()))).toBeLessThan(1_500);
    // The connection is dropped, and with it what ioredis keeps of the commands: nothing else waits.
    await sleep(100);
    expect(await elapsed(async () => statuses.push(await send(), await send()))).toBeLessThan(400);

    expect(statuses).toStrictEqual([404, 404, 429]);
    expect(logger.of('Redis error')).toMatchObject([{ level: 'warn' }]);
    expect(await elapsed(close)).toBeLessThan(2_000);
  });
});

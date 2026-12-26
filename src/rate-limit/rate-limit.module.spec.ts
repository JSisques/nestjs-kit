import 'reflect-metadata';

import type { IncomingMessage, ServerResponse } from 'node:http';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { UnauthenticatedException, type IAuthenticator } from '@jsisques/ddd-kit/transport';
import {
  Controller,
  Get,
  Module,
  Param,
  RequestMethod,
  UnauthorizedException,
  VersioningType,
  type INestApplication,
  type MiddlewareConsumer,
  type ModuleMetadata,
  type NestModule,
  type Type,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter, RouteConfig } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthModule } from '../auth/index.js';
import { ContextModule } from '../context/index.js';
import { HealthModule } from '../health/index.js';
import { HttpErrorsModule } from '../http/index.js';
import { MemoryCounter } from './memory-counter.js';
import { RateLimit, RateLimitModule, SkipRateLimit, type IRateLimitOptions, type IRateLimitRequest } from './index.js';

const ran: string[] = [];
let seenConfig: unknown;

@Controller('orders')
class OrderController {
  @Get()
  list() {
    ran.push('list');
    return [];
  }

  @Get('special')
  special() {
    ran.push('special');
    return {};
  }

  @Get('open')
  @SkipRateLimit()
  open() {
    ran.push('open');
    return {};
  }

  @Get('strict')
  @RateLimit({ limit: 1, windowMs: 60_000 })
  strict() {
    ran.push('strict');
    return {};
  }

  @Get('config-first')
  @RouteConfig({ note: 'kept' })
  @RateLimit({ limit: 1, windowMs: 60_000 })
  configFirst(...args: unknown[]) {
    void args;
    return {};
  }

  @Get('config-last/:id')
  @RateLimit({ limit: 1, windowMs: 60_000 })
  @RouteConfig({ note: 'kept' })
  configLast() {
    return {};
  }

  @Get(':id')
  @RateLimit({ limit: 1, windowMs: 60_000 })
  find(@Param('id') id: string) {
    ran.push('find');
    return { id };
  }
}

@Controller('config')
class ConfigController {
  @Get()
  @RouteConfig({ note: 'kept' })
  @RateLimit({ limit: 1, windowMs: 60_000 })
  read() {
    return {};
  }
}

const authenticator: IAuthenticator = {
  authenticate: async (token) => {
    if (!token.startsWith('user-')) throw new UnauthenticatedException();
    return { userId: token, tenantId: null };
  },
};

@Module({ providers: [{ provide: 'AUTHENTICATOR', useValue: authenticator }], exports: ['AUTHENTICATOR'] })
class IdentityModule {}

// A middleware that authenticates by itself, as those of many applications.
const authenticateOldWay = (request: IncomingMessage, response: ServerResponse, next: () => void) => {
  if (request.headers.authorization !== 'Bearer guess') return next();
  ran.push('middleware');
  response.writeHead(401).end();
};

const limits = { limit: 2, windowMs: 60_000 };

const appModule = (options: Partial<IRateLimitOptions> = {}, metadata: ModuleMetadata = {}): Type => {
  @Module({
    imports: [HttpErrorsModule.forRoot(), RateLimitModule.forRoot({ ...limits, ...options }), ...(metadata.imports ?? [])],
    controllers: [OrderController, ConfigController],
  })
  class AppModule implements NestModule {
    // A middleware of a module is a route for Express.
    configure(consumer: MiddlewareConsumer): void {
      consumer.apply(authenticateOldWay).forRoutes('{*path}', { path: '{*path}', method: RequestMethod.GET });
    }
  }
  return AppModule;
};

const adapters = [
  ['Express', (trust: boolean) => {
    const adapter = new ExpressAdapter();
    if (trust) adapter.getInstance().set('trust proxy', 'loopback');
    return adapter;
  }],
  ['Fastify', (trust: boolean) => new FastifyAdapter({ trustProxy: trust && 'loopback' })],
] as const;

describe.each(adapters)('RateLimitModule on %s', (name, adapter) => {
  let app: INestApplication | undefined;
  let url: string;

  const start = async (
    module: Type = appModule(),
    { trust = false, configure = () => {} }: { trust?: boolean; configure?: (app: INestApplication) => void } = {},
  ) => {
    app = await NestFactory.create(module, adapter(trust), { logger: false, abortOnError: false });
    configure(app);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  };

  const get = async (path: string, headers: Record<string, string> = {}, method = 'GET') => {
    const response = await fetch(`${url}${path}`, { headers, method });
    return { status: response.status, headers: response.headers, body: await response.text() };
  };

  const statuses = async (...paths: string[]) => {
    const all: number[] = [];
    for (const path of paths) all.push((await get(path)).status);
    return all;
  };

  const from = async (...ips: string[]) => {
    const all: number[] = [];
    for (const ip of ips) all.push((await get('/orders', { 'x-forwarded-for': ip })).status);
    return all;
  };

  afterEach(async () => {
    await app?.close();
    app = undefined;
    ran.length = 0;
  });

  it('should answer 429 with Problem Details and Retry-After over the limit, and run nothing', async () => {
    await start();
    expect(await statuses('/orders', '/orders')).toStrictEqual([200, 200]);
    ran.length = 0;

    const { status, headers, body } = await get('/orders?token=s3cret');

    expect(status).toBe(429);
    expect(headers.get('content-type')).toContain('application/problem+json');
    expect(Number(headers.get('retry-after'))).toBeGreaterThan(58);
    expect(Number(headers.get('retry-after'))).toBeLessThanOrEqual(60);
    expect(JSON.parse(body)).toMatchObject({ status: 429, detail: 'Too many requests', instance: '/orders' });
    expect(ran).toStrictEqual([]);
  });

  it('should answer the 429 of NestJS without HttpErrorsModule', async () => {
    @Module({ imports: [RateLimitModule.forRoot({ limit: 1, windowMs: 60_000 })], controllers: [OrderController] })
    class BareModule {}
    await start(BareModule);
    await get('/orders');

    const { status, body } = await get('/orders');

    expect(status).toBe(429);
    expect(JSON.parse(body)).toStrictEqual({ statusCode: 429, message: 'Too many requests' });
  });

  it('should share one count between routes and requests that match none', async () => {
    await start();

    expect(await statuses('/orders', '/nowhere', '/orders/special')).toStrictEqual([200, 404, 429]);
  });

  it('should let the client send again when the window ends', async () => {
    await start(appModule({ limit: 1, windowMs: 300 }));
    expect(await statuses('/orders', '/orders')).toStrictEqual([200, 429]);
    expect((await get('/orders')).headers.get('retry-after')).toBe('1');

    await new Promise((resolve) => setTimeout(resolve, 350));

    expect(await statuses('/orders', '/orders')).toStrictEqual([200, 429]);
  });

  it('should limit before authentication, also with an invalid credential', async () => {
    const auth = AuthModule.forRoot({ credentials: { api: { authenticator: 'AUTHENTICATOR' } } });
    await start(appModule({}, { imports: [ContextModule, IdentityModule, auth] }));
    const headers = { authorization: 'Bearer wrong' };
    expect((await get('/orders', headers)).status).toBe(401);
    expect((await get('/orders', headers)).status).toBe(401);

    const rejected = await get('/orders', headers);

    expect(rejected.status).toBe(429);
    expect(rejected.headers.get('www-authenticate')).toBeNull();
    expect((await get('/orders', { authorization: 'Bearer user-1' })).status).toBe(429);
    expect(ran).toStrictEqual([]);
  });

  it('should never limit the probes', async () => {
    await start(appModule({}, { imports: [HealthModule.forRoot()] }));
    expect(await statuses('/orders', '/orders', '/orders')).toStrictEqual([200, 200, 429]);

    expect(await statuses('/health/live', '/health/ready', '/health/live?x=1', '/health/ready', '/health/live')).toStrictEqual([200, 200, 200, 200, 200]);
    expect((await get('/health/live', {}, 'HEAD')).status).toBe(200);
  });

  it('should not count the probes', async () => {
    await start(appModule({}, { imports: [HealthModule.forRoot()] }));
    await statuses('/health/live', '/health/ready', '/health/live');

    expect(await statuses('/orders', '/orders', '/orders')).toStrictEqual([200, 200, 429]);
  });

  it('should not limit a route with @SkipRateLimit, nor count it', async () => {
    await start();

    expect(await statuses('/orders/open', '/orders/open', '/orders/open', '/orders', '/orders', '/orders', '/orders/open')).toStrictEqual([
      200, 200, 200, 200, 200, 429, 200,
    ]);
  });

  it('should count a route with @RateLimit on its own, with and without params', async () => {
    await start();

    expect(await statuses('/orders/strict', '/orders/strict')).toStrictEqual([200, 429]);
    // All the values of a parameter are one route.
    expect(await statuses('/orders/1', '/orders/2')).toStrictEqual([200, 429]);
    expect(ran).toStrictEqual(['strict', 'find']);
    expect(await statuses('/orders', '/orders', '/orders')).toStrictEqual([200, 200, 429]);
  });

  it('should apply @RateLimit to HEAD, which runs the route of GET', async () => {
    await start();
    await get('/orders/strict');

    expect((await get('/orders/strict', {}, 'HEAD')).status).toBe(429);
  });

  it('should not hide an undecorated route behind a decorated one', async () => {
    await start(appModule({ limit: 5 }));

    expect(await statuses('/orders/special', '/orders/special', '/orders/special')).toStrictEqual([200, 200, 200]);
  });

  it.each([
    ['a global prefix', '/api', (application: INestApplication) => void application.setGlobalPrefix('api')],
    ['URI versioning', '/v1', (application: INestApplication) => void application.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })],
  ])('should apply @RateLimit under %s', async (_case, prefix, configure) => {
    await start(appModule(), { configure });

    expect(await statuses(`${prefix}/orders/strict`, `${prefix}/orders/strict`)).toStrictEqual([200, 429]);
    expect(await statuses(`${prefix}/orders/1`, `${prefix}/orders/2`)).toStrictEqual([200, 429]);
  });

  it.each(['/orders/config-first', '/orders/config-last/1', '/config'])('should apply @RateLimit next to @RouteConfig: %s', async (path) => {
    await start();

    expect(await statuses(path, path)).toStrictEqual([200, 429]);
  });

  it.runIf(name === 'Fastify')('should keep the @RouteConfig of a limited route', async () => {
    await start(appModule(), {
      configure: (application) => {
        application.getHttpAdapter().getInstance().addHook('preHandler', async (request: { routeOptions: { config: { note?: string } } }) => {
          seenConfig = request.routeOptions.config.note;
        });
      },
    });

    await get('/config');

    expect(seenConfig).toBe('kept');
  });

  it('should limit before the middlewares of the modules, inside the execution context', async () => {
    await start(appModule({}, { imports: [ContextModule] }));
    const guess = () => get('/orders', { authorization: 'Bearer guess' });

    expect([(await guess()).status, (await guess()).status]).toStrictEqual([401, 401]);
    const { status, headers } = await guess();
    expect([status, headers.has('x-correlation-id'), ran]).toStrictEqual([429, true, ['middleware', 'middleware']]);
  });

  it.runIf(name === 'Fastify')('should keep the onRequest hook of the application', async () => {
    const hook = vi.fn((_request: unknown, _reply: unknown, done: () => void) => done());
    await start(appModule(), { configure: (it) => (it.getHttpAdapter() as FastifyAdapter).setOnRequestHook(hook) });

    expect(await statuses('/orders/1', '/orders/1')).toStrictEqual([200, 429]);
    expect(hook).toHaveBeenCalledTimes(2);
  });

  it('should ignore X-Forwarded-For by default', async () => {
    await start();

    expect(await from('1.1.1.1', '2.2.2.2', '3.3.3.3')).toStrictEqual([200, 200, 429]);
  });

  it('should count by the forwarded address when the application trusts its proxy', async () => {
    await start(appModule({ limit: 1 }), { trust: true });

    expect(await from('1.1.1.1', '2.2.2.2', '1.1.1.1')).toStrictEqual([200, 200, 429]);
  });

  it('should count an IPv6 address by its /64, and an IPv4-mapped one as its IPv4', async () => {
    await start(appModule({ limit: 1 }), { trust: true });

    expect(await from('2001:db8:1:2::1', '2001:0DB8:0001:0002:ffff:ffff:ffff:ffff', '2001:db8:1:3::1')).toStrictEqual([200, 429, 200]);
    expect(await from('1.2.3.4', '::ffff:1.2.3.4', '::ffff:102:304', '::ffff:1.2.3.5')).toStrictEqual([200, 429, 429, 200]);
  });

  it('should count by the key of the application, which can use its providers', async () => {
    const key: IRateLimitOptions['key'] = async (request, moduleRef) => {
      const token = request.headers.authorization?.slice('Bearer '.length);
      if (!token) return undefined;
      return (await moduleRef.get<IAuthenticator>('AUTHENTICATOR', { strict: false }).authenticate(token)).userId;
    };
    await start(appModule({ limit: 1, key }, { imports: [IdentityModule] }));
    const as = async (token?: string) => (await get('/orders', token ? { authorization: `Bearer ${token}` } : {})).status;

    expect([await as('user-1'), await as('user-2'), await as('user-1')]).toStrictEqual([200, 200, 429]);
    // Nothing and an invalid token both count by the IP address.
    expect([await as(), await as('wrong-1'), await as('wrong-2')]).toStrictEqual([200, 429, 429]);
  });

  it('should refuse an address with too many invalid credentials, also with a valid one', async () => {
    const authenticate = vi.fn((token: string) =>
      token === 'nest' ? Promise.reject(new UnauthorizedException()) : authenticator.authenticate(token),
    );
    const key = async ({ headers }: IRateLimitRequest) => headers.authorization && (await authenticate(headers.authorization)).userId;
    await start(appModule({ limit: 2, key }), { trust: true });
    const as = async (token: string, ip: string) => (await get('/orders', { authorization: token, 'x-forwarded-for': ip })).status;

    expect([await as('wrong', '1.1.1.1'), await as('nest', '1.1.1.1')]).toStrictEqual([200, 200]);
    const { status, headers } = await get('/orders', { authorization: 'user-1', 'x-forwarded-for': '1.1.1.1' });

    expect(status).toBe(429);
    expect(Number(headers.get('retry-after'))).toBeGreaterThan(58);
    // Not even verified.
    expect(authenticate).toHaveBeenCalledTimes(2);
    expect(await as('user-1', '2.2.2.2')).toBe(200);
  });

  it('should not refuse a user for the requests without a credential of the same address', async () => {
    const key = ({ headers }: IRateLimitRequest) => headers.authorization;
    await start(appModule({ limit: 1, key }));

    expect(await statuses('/orders', '/orders')).toStrictEqual([200, 429]);
    expect((await get('/orders', { authorization: 'user-1' })).status).toBe(200);
  });

  it('should count the requests whose key function fails', async () => {
    await start(appModule({ limit: 2, key: () => Promise.reject(new Error('down')) }));

    expect(await statuses('/orders', '/orders', '/orders')).toStrictEqual([500, 500, 429]);
  });

  it('should not start when forRoot is imported twice', async () => {
    await expect(start(appModule({}, { imports: [RateLimitModule.forRoot({ limit: 5, windowMs: 1_000 })] }))).rejects.toThrow(
      'RateLimitModule: import forRoot once, in the root module.',
    );
  });

  // Fastify accepts each path once.
  it.runIf(name === 'Express')('should apply every limit of the routes that share a path', async () => {
    @Controller({ path: 'shared', host: 'a.test' })
    class FirstHostController {
      @Get('skipped')
      @SkipRateLimit()
      skipped() {
        return {};
      }

      @Get('general')
      general() {
        return {};
      }

      @Get('looser')
      @RateLimit({ limit: 1_000, windowMs: 60_000 })
      looser() {
        return {};
      }
    }
    @Controller({ path: 'shared', host: '127.0.0.1' })
    class SecondHostController {
      @Get('skipped')
      skipped() {
        return {};
      }

      @Get('general')
      @RateLimit({ limit: 1, windowMs: 60_000 })
      general() {
        return {};
      }

      @Get('looser')
      looser() {
        return {};
      }
    }
    @Module({ imports: [RateLimitModule.forRoot(limits)], controllers: [FirstHostController, SecondHostController] })
    class HostsModule {}
    await start(HostsModule);

    expect(await statuses('/shared/general')).toStrictEqual([200]);
    expect(await statuses('/shared/skipped', '/shared/looser')).toStrictEqual([200, 429]);
  });

  it('should answer the error of a key function that fails, and run nothing', async () => {
    await start(
      appModule({
        key: () => {
          throw new Error('s3cret host');
        },
      }),
    );

    const { status, body } = await get('/orders');

    expect(status).toBe(500);
    expect(body).not.toContain('s3cret');
    expect(ran).toStrictEqual([]);
  });

  it('should answer 429 with CORS headers, and not count preflights', async () => {
    await start(appModule({ limit: 1 }), { configure: (application) => application.enableCors() });
    const origin = 'http://a.test';
    const preflight = async () => (await get('/orders', { origin, 'access-control-request-method': 'GET' }, 'OPTIONS')).status;

    expect([await preflight(), await preflight()]).toStrictEqual([204, 204]);
    expect((await get('/orders', { origin })).status).toBe(200);
    const rejected = await get('/orders', { origin });

    expect(rejected.status).toBe(429);
    expect(rejected.headers.get('access-control-allow-origin')).toBe('*');
    expect(await preflight()).toBe(204);
  });

  it('should limit an application of a testing module', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [appModule({ limit: 1 })] }).compile();
    app = moduleRef.createNestApplication(adapter(false));
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();

    expect(await statuses('/orders', '/orders')).toStrictEqual([200, 429]);
  });
});

describe('RateLimitModule wiring', () => {
  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, '5' as never, undefined as never])(
    'should reject a limit or a window of %s',
    (value) => {
      expect(() => RateLimitModule.forRoot({ limit: value, windowMs: 1 })).toThrow('RateLimitModule: limit must be an integer > 0');
      expect(() => RateLimitModule.forRoot({ limit: 1, windowMs: value })).toThrow('RateLimitModule: windowMs must be an integer > 0');
      expect(() => RateLimit({ limit: value, windowMs: 1 })).toThrow('@RateLimit: limit must be an integer > 0');
      expect(() => RateLimit({ limit: 1, windowMs: value })).toThrow('@RateLimit: windowMs must be an integer > 0');
    },
  );

  it('should reject a client as the Redis connection', () => {
    expect(() => RateLimitModule.forRoot({ ...limits, redis: { duplicate: () => {} } as never })).toThrow(
      'RateLimitModule: redis must be the options of a Redis connection, not a client',
    );
  });

  it('should start an application context without HTTP', async () => {
    const context = await NestFactory.createApplicationContext(appModule(), { logger: false, abortOnError: false });

    await expect(context.close()).resolves.toBeUndefined();
  });

  it('should count in memory without loading ioredis', async () => {
    vi.doMock('ioredis', () => {
      throw new Error('not installed');
    });
    vi.resetModules();
    try {
      const fresh = await import('./index.js');
      const startWith = async (redis?: object) => {
        const app = await NestFactory.create(fresh.RateLimitModule.forRoot({ limit: 1, windowMs: 60_000, ...(redis && { redis }) }) as never, {
          logger: false,
          abortOnError: false,
        });
        try {
          await app.listen(0, '127.0.0.1');
          const url = await app.getUrl();
          return [(await fetch(url)).status, (await fetch(url)).status];
        } finally {
          await app.close();
        }
      };

      expect(await startWith()).toStrictEqual([404, 429]);
      // Proves that the mock works: with Redis, the client is loaded.
      await expect(startWith({})).rejects.toThrow();
    } finally {
      vi.doUnmock('ioredis');
      vi.resetModules();
    }
  });
});

describe('MemoryCounter', () => {
  it('should drop the oldest counts over 100 000, and no recent one', () => {
    const counter = new MemoryCounter();
    for (let n = 0; n <= 100_000; n += 1) counter.increment(`key-${n}`, 60_000);

    expect(counter.increment('key-0', 60_000).count).toBe(1);
    expect(counter.increment('key-60000', 60_000).count).toBe(2);
    expect(counter.increment('key-100000', 60_000).count).toBe(2);
  });

  it('should not grow while the same clients come back in new windows', () => {
    setFlagsFromString('--expose_gc');
    const collect = runInNewContext('gc') as () => void;
    const counter = new MemoryCounter();
    const comeBack = (times: number) => {
      for (let n = 0; n < times; n += 1) counter.increment(`key-${n % 1_000}`, 0);
      collect();
      return process.memoryUsage().heapUsed;
    };
    const before = comeBack(10_000);
    expect(comeBack(1_000_000) - before).toBeLessThan(5_000_000);
  });
});

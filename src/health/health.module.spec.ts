import 'reflect-metadata';

import type { Server } from 'node:http';

import type { IHealthIndicator, IHealthResult, ILogger } from '@jsisques/ddd-kit/application';
import {
  Controller,
  Get,
  Global,
  Inject,
  Injectable,
  Module,
  Scope,
  VersioningType,
  type CanActivate,
  type INestApplication,
  type OnModuleDestroy,
  type Provider,
} from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContextModule } from '../context/index.js';
import { HttpErrorsModule } from '../http/index.js';
import { HealthIndicator, HealthModule, LOGGER, type IHealthOptions } from './index.js';

const healthy = (): Promise<IHealthResult> => Promise.resolve({ status: 'healthy', details: { host: 'db.internal' } });

// What each dependency answers, and how often it was asked.
@Injectable()
class Dependencies {
  static database = healthy;
  static queue = healthy;
  static calls: string[] = [];

  ask(name: 'database' | 'queue'): Promise<IHealthResult> {
    Dependencies.calls.push(name);
    return name === 'database' ? Dependencies.database() : Dependencies.queue();
  }
}

@HealthIndicator()
class DatabaseIndicator implements IHealthIndicator {
  readonly name = 'database';
  constructor(@Inject(Dependencies) private readonly dependencies: Dependencies) {}
  check() {
    return this.dependencies.ask('database');
  }
}

@HealthIndicator()
class QueueIndicator implements IHealthIndicator {
  readonly name = 'queue';
  constructor(@Inject(Dependencies) private readonly dependencies: Dependencies) {}
  check() {
    return this.dependencies.ask('queue');
  }
}

@Module({ providers: [Dependencies, DatabaseIndicator, { provide: 'ALIAS', useExisting: DatabaseIndicator }] })
class DatabaseModule {}

@Module({ providers: [Dependencies, QueueIndicator] })
class QueueModule {}

const logged: { level: string; message: string; fields: Record<string, unknown> }[] = [];
const fakeLogger: ILogger = { log: (level, message, fields = {}) => void logged.push({ level, message, fields }) };

@Global()
@Module({ providers: [{ provide: LOGGER, useValue: fakeLogger }], exports: [LOGGER] })
class LoggerModule {}

const rejectAll: CanActivate = { canActivate: () => false };

@Controller('plants')
class PlantController {
  @Get()
  list() {
    return [];
  }
}

const appModule = (options?: IHealthOptions, providers: Provider[] = [], imports = [LoggerModule, DatabaseModule, QueueModule]) => {
  @Module({ imports: [...imports, HealthModule.forRoot(options)], providers })
  class AppModule {}
  return AppModule;
};

const adapters = [
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
] as const;

describe.each(adapters)('HealthModule on %s', (_name, adapter) => {
  let app: INestApplication | undefined;
  let url: string;

  const start = async (module: object, configure: (app: INestApplication) => void = () => {}) => {
    app = await NestFactory.create(module as never, adapter(), { logger: false, abortOnError: false });
    configure(app);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  };

  const probe = async (path: string) => {
    const response = await fetch(`${url}${path}`);
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as unknown, headers: response.headers };
  };

  const up = { status: 'healthy' };
  const down = { status: 'unhealthy' };

  beforeEach(() => {
    Dependencies.database = healthy;
    Dependencies.queue = healthy;
    Dependencies.calls = [];
    logged.length = 0;
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('should run every indicator of every module once and keep their details out of a ready answer', async () => {
    await start(appModule());

    const { status, body } = await probe('/health/ready');

    expect(status).toBe(200);
    expect(body).toStrictEqual({ status: 'healthy', indicators: { database: up, queue: up } });
    expect(Dependencies.calls.sort()).toStrictEqual(['database', 'queue']);
    expect(logged).toStrictEqual([]);
  });

  it('should answer live without running any indicator, even an unhealthy one', async () => {
    Dependencies.database = () => Promise.resolve({ status: 'unhealthy' });
    await start(appModule());

    const { status, body } = await probe('/health/live');

    expect(status).toBe(200);
    expect(body).toStrictEqual(up);
    expect(Dependencies.calls).toStrictEqual([]);
    expect(logged).toStrictEqual([]);
  });

  it('should answer 503 naming the unhealthy indicator, and write its details to the log only', async () => {
    Dependencies.database = () => Promise.resolve({ status: 'unhealthy', details: { host: 'db.internal' } });
    await start(appModule());

    const { status, body, text } = await probe('/health/ready');

    expect(status).toBe(503);
    expect(body).toStrictEqual({ status: 'unhealthy', indicators: { database: down, queue: up } });
    expect(text).not.toContain('db.internal');
    expect(logged).toStrictEqual([
      { level: 'warn', message: 'Health check failed', fields: { indicator: 'database', details: { host: 'db.internal' }, error: undefined } },
    ]);
  });

  it('should report a check that throws, with its error in the log only', async () => {
    const error = new Error('s3cret password');
    Dependencies.queue = () => Promise.reject(error);
    await start(appModule());

    const { status, body, text } = await probe('/health/ready');

    expect(status).toBe(503);
    expect(body).toStrictEqual({ status: 'unhealthy', indicators: { database: up, queue: down } });
    expect(text).not.toContain('s3cret');
    expect(logged).toStrictEqual([{ level: 'warn', message: 'Health check failed', fields: { indicator: 'queue', details: undefined, error } }]);
  });

  it('should report a check that exceeds timeoutMs, once per indicator and readiness check', async () => {
    Dependencies.database = () => new Promise(() => {});
    Dependencies.queue = () => new Promise(() => {});
    await start(appModule({ timeoutMs: 20 }));

    const { status, body, text } = await probe('/health/ready');
    await probe('/health/ready');

    expect(status).toBe(503);
    expect(body).toStrictEqual({ status: 'unhealthy', indicators: { database: down, queue: down } });
    expect(text).not.toContain('20 ms');
    expect(logged.map(({ level, fields }) => [level, fields['indicator'], (fields['error'] as Error).message.includes('within 20 ms')])).toStrictEqual([
      ['warn', 'database', true],
      ['warn', 'queue', true],
      ['warn', 'database', true],
      ['warn', 'queue', true],
    ]);
  });

  it('should share the check in progress between overlapping probes, and run a new one afterwards', async () => {
    let answer: (result: IHealthResult) => void = () => {};
    Dependencies.database = () => new Promise((resolve) => (answer = resolve));
    await start(appModule());
    let arrived = 0;
    (app?.getHttpServer() as Server).on('request', () => arrived++);

    const probes = [probe('/health/ready'), probe('/health/ready'), probe('/health/ready')];
    await vi.waitFor(() => expect(arrived).toBe(3));
    // Its answer comes after the three probes have reached their route.
    await probe('/health/live');
    const calls = [...Dependencies.calls].sort();
    answer({ status: 'unhealthy' });
    const answers = await Promise.all(probes);

    expect(calls).toStrictEqual(['database', 'queue']);
    expect(answers.map(({ status, body }) => [status, body])).toStrictEqual(
      Array(3).fill([503, { status: 'unhealthy', indicators: { database: down, queue: up } }]),
    );
    expect(logged).toHaveLength(1);

    Dependencies.database = healthy;
    expect((await probe('/health/ready')).status).toBe(200);
    expect(Dependencies.calls).toHaveLength(4);
  });

  it('should ask a dependency that hangs once per timeoutMs, and recover while the old check still hangs', async () => {
    Dependencies.database = () => new Promise(() => {});
    await start(appModule({ timeoutMs: 200 }));

    const answers = await Promise.all([probe('/health/ready'), probe('/health/ready')]);
    expect(answers.map(({ status }) => status)).toStrictEqual([503, 503]);
    expect(Dependencies.calls.sort()).toStrictEqual(['database', 'queue']);

    Dependencies.database = healthy;
    expect((await probe('/health/ready')).status).toBe(200);
    expect(Dependencies.calls).toHaveLength(4);
  });

  it('should run a new check after one that rejects', async () => {
    Dependencies.database = () => Promise.resolve({ status: 'unhealthy' });
    const log = vi.spyOn(fakeLogger, 'log').mockImplementation(() => {
      throw new Error('logger down');
    });
    await start(appModule());

    const { status } = await fetch(`${url}/health/ready`);
    log.mockRestore();
    expect(status).toBe(500);

    Dependencies.database = healthy;
    expect((await probe('/health/ready')).status).toBe(200);
  });

  it('should write to the console without a logger of the application', async () => {
    Dependencies.database = () => Promise.resolve({ status: 'unhealthy' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await start(appModule({}, [], [DatabaseModule]));

    await probe('/health/ready');

    expect(warn.mock.calls).toStrictEqual([['warn Health check failed {"indicator":"database"}']]);
    warn.mockRestore();
  });

  it.each([
    ['with', { livePath: '/alive', readyPath: '/status/ready' }],
    ['without', { livePath: 'alive', readyPath: 'status/ready' }],
  ])('should serve the configured paths %s a leading slash instead of the default ones', async (_name, paths) => {
    await start(appModule(paths));

    expect((await probe('/alive')).body).toStrictEqual(up);
    expect((await probe('/status/ready')).status).toBe(200);
    expect((await probe('/health/live')).status).toBe(404);
    expect((await probe('/health/ready')).status).toBe(404);
  });

  it('should keep the probes out of the global prefix, the versioning and the global guards', async () => {
    @Module({ imports: [appModule(undefined, [{ provide: APP_GUARD, useValue: rejectAll }])], controllers: [PlantController] })
    class GuardedModule {}
    await start(GuardedModule, (application) => {
      application.setGlobalPrefix('api');
      application.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
      application.useGlobalGuards(rejectAll);
    });

    expect((await probe('/api/v1/plants')).status).toBe(403);
    expect((await probe('/health/live')).status).toBe(200);
    expect((await probe('/health/ready')).status).toBe(200);
    expect((await probe('/api/v1/health/live')).status).toBe(404);
  });

  it('should be ready without any indicator', async () => {
    await start(appModule({}, [], []));

    const { status, body } = await probe('/health/ready');

    expect(status).toBe(200);
    expect(body).toStrictEqual({ status: 'healthy', indicators: {} });
  });

  it('should carry the correlation id next to HttpErrorsModule and ContextModule', async () => {
    Dependencies.database = () => Promise.resolve({ status: 'unhealthy' });
    @Module({ imports: [ContextModule, HttpErrorsModule.forRoot(), appModule()] })
    class FullModule {}
    await start(FullModule);

    const live = await fetch(`${url}/health/live`, { headers: { 'x-correlation-id': 'probe-1' } });
    const ready = await fetch(`${url}/health/ready`, { headers: { 'x-correlation-id': 'probe-2' } });

    expect([live.status, live.headers.get('x-correlation-id')]).toStrictEqual([200, 'probe-1']);
    expect([ready.status, ready.headers.get('x-correlation-id')]).toStrictEqual([503, 'probe-2']);
    expect(await ready.json()).toStrictEqual({ status: 'unhealthy', indicators: { database: down, queue: up } });
  });

  it('should stop being ready, but stay alive, as soon as the shutdown starts', async () => {
    let started = () => {};
    let release = () => {};
    const destroying = new Promise<void>((resolve) => (started = resolve));
    // A provider of the root module, which NestJS destroys before the modules it imports.
    const slow: OnModuleDestroy = {
      onModuleDestroy: () => {
        started();
        return new Promise<void>((resolve) => (release = resolve));
      },
    };
    await start(appModule({}, [{ provide: 'SLOW', useValue: slow }]));

    const closing = app?.close();
    await destroying;
    const ready = await probe('/health/ready');
    const live = await probe('/health/live');
    release();
    await closing;
    app = undefined;

    expect([ready.status, ready.body]).toStrictEqual([503, { status: 'unhealthy', indicators: {} }]);
    expect([live.status, live.body]).toStrictEqual([200, up]);
    expect(Dependencies.calls).toStrictEqual([]);
    expect(logged).toStrictEqual([]);
  });

  it('should not wait for the check in progress once the shutdown starts', async () => {
    let answer: (result: IHealthResult) => void = () => {};
    Dependencies.database = () => new Promise((resolve) => (answer = resolve));
    let started = () => {};
    let release = () => {};
    const destroying = new Promise<void>((resolve) => (started = resolve));
    const slow: OnModuleDestroy = {
      onModuleDestroy: () => {
        started();
        return new Promise<void>((resolve) => (release = resolve));
      },
    };
    await start(appModule({}, [{ provide: 'SLOW', useValue: slow }]));

    const waiting = probe('/health/ready');
    await vi.waitFor(() => expect(Dependencies.calls).toHaveLength(2));
    const closing = app?.close();
    await destroying;
    const ready = await probe('/health/ready');
    answer({ status: 'healthy' });
    await waiting;
    release();
    await closing;
    app = undefined;

    expect([ready.status, ready.body]).toStrictEqual([503, { status: 'unhealthy', indicators: {} }]);
    expect(Dependencies.calls).toHaveLength(2);
  });

  @HealthIndicator()
  class SameName implements IHealthIndicator {
    readonly name = 'database';
    check = healthy;
  }

  @Injectable({ scope: Scope.REQUEST })
  class PerRequest {}

  @HealthIndicator()
  @Injectable({ scope: Scope.REQUEST })
  class RequestScoped extends SameName {}

  @HealthIndicator()
  class DependsOnRequest extends SameName {
    constructor(@Inject(PerRequest) readonly dependency: PerRequest) {
      super();
    }
  }

  @HealthIndicator()
  @Injectable({ scope: Scope.TRANSIENT })
  class Transient extends SameName {}

  it.each([
    ['a repeated name', [SameName], 'more than one indicator is named "database"'],
    ['a request-scoped indicator', [RequestScoped], 'RequestScoped cannot be a health indicator: it is request-scoped'],
    ['a request-scoped dependency', [PerRequest, DependsOnRequest], 'DependsOnRequest cannot be a health indicator: it is request-scoped'],
    ['a transient indicator', [Transient], 'Transient cannot be a health indicator: it is transient. Health indicators must be singletons.'],
  ])('should not start with %s', async (_case, providers, message) => {
    await expect(start(appModule({}, providers))).rejects.toThrow(message);
  });

  it('should start in an application without HTTP', async () => {
    const context = await NestFactory.createApplicationContext(appModule(), { logger: false, abortOnError: false });

    await expect(context.close()).resolves.toBeUndefined();
  });
});

it('should reject at compile time a class that cannot be a health indicator', () => {
  // @ts-expect-error: no check()
  @HealthIndicator()
  class NoCheck {
    readonly name = 'nothing';
  }

  expect(NoCheck).toBeDefined();
});

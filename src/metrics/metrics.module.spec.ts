import 'reflect-metadata';

import { Command, type ICommandBus, type ICommandHandler, type IMetrics } from '@jsisques/ddd-kit/application';
import { Controller, Get, Module, VersioningType, type CanActivate, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { COMMAND_BUS, CommandHandler, CqrsModule } from '../cqrs/index.js';
import { METRICS, MetricsModule, type IMetricsOptions } from './index.js';

const TOKEN = 's3cret-token';

class CreatePlant extends Command<string> {
  constructor(readonly name: string) {
    super();
  }
}

@CommandHandler(CreatePlant)
class CreatePlantHandler implements ICommandHandler<CreatePlant> {
  readonly execute = (command: CreatePlant) =>
    command.name === 'weed' ? Promise.reject(new Error('Not a plant')) : Promise.resolve(command.name);
}

const rejectAll: CanActivate = { canActivate: () => false };

@Controller('plants')
class PlantController {
  @Get()
  list() {
    return [];
  }
}

const adapters = [
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
] as const;

describe.each(adapters)('MetricsModule on %s', (_name, adapter) => {
  let app: INestApplication | undefined;
  let url: string;

  const start = async (options: IMetricsOptions, configure: (app: INestApplication) => void = () => {}) => {
    @Module({
      imports: [CqrsModule.forRoot(), MetricsModule.forRoot(options)],
      controllers: [PlantController],
      providers: [CreatePlantHandler],
    })
    class AppModule {}
    app = await NestFactory.create(AppModule, adapter(), { logger: false, abortOnError: false });
    configure(app);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    return app;
  };

  const scrape = async (path = '/metrics', authorization: string | undefined = `Bearer ${TOKEN}`) => {
    const response = await fetch(`${url}${path}`, { headers: authorization ? { authorization } : {} });
    return { status: response.status, headers: response.headers, lines: (await response.text()).split('\n') };
  };

  afterEach(async () => {
    vi.restoreAllMocks();
    await app?.close();
    app = undefined;
  });

  it('should serve in the format of Prometheus what is recorded through METRICS', async () => {
    const metrics = (await start({ token: TOKEN })).get<IMetrics>(METRICS);
    metrics.increment('orders.placed', { country: 'es' });
    metrics.increment('orders.placed', { country: 'es' });
    metrics.increment('orders.placed', { country: 'fr' });
    metrics.increment('logins');
    metrics.observe('payment.duration', 12, { provider: 'acme' });
    metrics.observe('payment.duration', 30, { provider: 'acme' });

    const { status, headers, lines } = await scrape();

    expect(status).toBe(200);
    expect(headers.get('content-type')).toBe('text/plain; version=0.0.4; charset=utf-8');
    expect(lines).toEqual(
      expect.arrayContaining([
        '# TYPE orders_placed_total counter',
        'orders_placed_total{country="es"} 2',
        'orders_placed_total{country="fr"} 1',
        'logins_total 1',
        '# TYPE payment_duration histogram',
        'payment_duration_count{provider="acme"} 2',
        'payment_duration_sum{provider="acme"} 42',
        'payment_duration_bucket{provider="acme",le="10"} 0',
        'payment_duration_bucket{provider="acme",le="25"} 1',
        'payment_duration_bucket{provider="acme",le="+Inf"} 2',
      ]),
    );
    expect(lines.filter((line) => /target_info|otel_scope/.test(line))).toStrictEqual([]);
  });

  it('should serve the metrics that the observability of CqrsModule records', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const commands = (await start({ token: TOKEN })).get<ICommandBus>(COMMAND_BUS);
    await commands.dispatch(new CreatePlant('fern'));
    await commands.dispatch(new CreatePlant('moss'));
    await expect(commands.dispatch(new CreatePlant('weed'))).rejects.toThrow('Not a plant');

    const { lines } = await scrape();

    expect(lines).toEqual(
      expect.arrayContaining([
        'bus_message_total{message="CreatePlant",outcome="success"} 2',
        'bus_message_total{message="CreatePlant",outcome="error"} 1',
        'bus_message_duration_count{message="CreatePlant",outcome="success"} 2',
        'bus_message_duration_count{message="CreatePlant",outcome="error"} 1',
      ]),
    );
  });

  it.each([
    ['no credentials', '', 'Bearer'],
    ['another token', 'Bearer wrong', 'Bearer error="invalid_token"'],
    ['the start of the token', `Bearer ${TOKEN.slice(0, -1)}`, 'Bearer error="invalid_token"'],
    ['another letter case', `Bearer ${TOKEN.toUpperCase()}`, 'Bearer error="invalid_token"'],
    ['more after the token', `Bearer ${TOKEN} x`, 'Bearer error="invalid_token"'],
    ['another scheme', `Basic ${TOKEN}`, 'Bearer error="invalid_token"'],
  ])('should answer 401 without any metric to %s', async (_case, authorization, challenge) => {
    (await start({ token: TOKEN })).get<IMetrics>(METRICS).increment('logins');

    const { status, headers, lines } = await scrape('/metrics', authorization);

    expect(status).toBe(401);
    expect(headers.get('www-authenticate')).toBe(challenge);
    expect(lines).toStrictEqual(['']);
  });

  it('should serve anyone with allowAnonymous', async () => {
    (await start({ allowAnonymous: true })).get<IMetrics>(METRICS).increment('logins');

    const { status, lines } = await scrape('/metrics', '');

    expect(status).toBe(200);
    expect(lines).toContain('logins_total 1');
  });

  it('should still ask for the token when allowAnonymous is set too', async () => {
    await start({ token: TOKEN, allowAnonymous: true });

    expect((await scrape('/metrics', '')).status).toBe(401);
    expect((await scrape()).status).toBe(200);
  });

  it.each([
    ['without a token', {}],
    ['with an undefined token', { token: undefined }],
    ['with an empty token', { token: '' }],
  ])('should not start %s', async (_case, options) => {
    await expect(start(options)).rejects.toThrow('MetricsModule: set a token or readers, or set allowAnonymous to serve the metrics to anyone.');
  });

  it('should not start with a token that no header can carry', async () => {
    await expect(start({ token: `${TOKEN}\n` })).rejects.toThrow('MetricsModule: the token cannot contain whitespace.');
  });

  it.each(['/internal/metrics', 'internal/metrics'])('should serve the configured path %s instead of the default one', async (path) => {
    await start({ token: TOKEN, path });

    expect((await scrape('/internal/metrics')).status).toBe(200);
    expect((await scrape('/metrics')).status).toBe(404);
  });

  it('should stay out of the global prefix, the versioning and the global guards', async () => {
    await start({ token: TOKEN }, (application) => {
      application.setGlobalPrefix('api');
      application.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
      application.useGlobalGuards(rejectAll);
    });

    expect((await scrape('/api/v1/plants')).status).toBe(403);
    expect((await scrape('/metrics')).status).toBe(200);
    expect((await scrape('/api/v1/metrics')).status).toBe(404);
  });

  it('should keep the metrics of two applications apart', async () => {
    const first = await start({ token: TOKEN });
    first.get<IMetrics>(METRICS).increment('logins');
    await start({ token: TOKEN });

    const { status, lines } = await scrape();
    await first.close();

    expect(status).toBe(200);
    expect(lines).not.toContain('logins_total 1');
  });
});

it('should record in an application without HTTP', async () => {
  @Module({ imports: [MetricsModule.forRoot({ token: TOKEN })] })
  class WorkerModule {}
  const context = await NestFactory.createApplicationContext(WorkerModule, { logger: false, abortOnError: false });

  expect(() => context.get<IMetrics>(METRICS).increment('logins')).not.toThrow();
  await context.close();
});

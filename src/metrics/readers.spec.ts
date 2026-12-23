import 'reflect-metadata';

import { Command, type ICommandBus, type ICommandHandler, type ILogger, type IMetrics } from '@jsisques/ddd-kit/application';
import { Controller, Get, Global, Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AggregationTemporality, InMemoryMetricExporter, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { COMMAND_BUS, CommandHandler, CqrsModule } from '../cqrs/index.js';
import { LOGGER } from '../logging/logger.token.js';
import { METRICS, MetricsModule, type IMetricsOptions } from './index.js';

const TOKEN = 's3cret-token';

class CreatePlant extends Command<string> {
  constructor(readonly name: string) {
    super();
  }
}

@CommandHandler(CreatePlant)
class CreatePlantHandler implements ICommandHandler<CreatePlant> {
  readonly execute = (command: CreatePlant) => Promise.resolve(command.name);
}

@Controller('plants')
class PlantController {
  @Get()
  list() {
    return [];
  }
}

// A long interval, so only the close flushes.
const destination = (exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE)) => ({
  exporter,
  reader: new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 3_600_000 }),
});

const exportedNames = (exporter: InMemoryMetricExporter) =>
  exporter.getMetrics().flatMap(({ scopeMetrics }) => scopeMetrics.flatMap(({ metrics }) => metrics.map(({ descriptor }) => descriptor.name)));

describe.each([
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
])('Readers of MetricsModule on %s', (_name, adapter) => {
  let app: INestApplication | undefined;
  let url: string;

  const start = async (options: IMetricsOptions) => {
    @Module({
      imports: [CqrsModule.forRoot(), MetricsModule.forRoot(options)],
      controllers: [PlantController],
      providers: [CreatePlantHandler],
    })
    class AppModule {}
    app = await NestFactory.create(AppModule, adapter(), { logger: false, abortOnError: false });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    return app;
  };

  const scrape = async (authorization?: string) => {
    const response = await fetch(`${url}/metrics`, { headers: authorization ? { authorization } : {} });
    return { status: response.status, body: await response.text() };
  };

  afterEach(async () => {
    vi.restoreAllMocks();
    await app?.close();
    app = undefined;
  });

  it('should send every metric to the readers on close, and still serve them at /metrics', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const { exporter, reader } = destination();
    const application = await start({ token: TOKEN, readers: [reader] });
    await application.get<ICommandBus>(COMMAND_BUS).dispatch(new CreatePlant('fern'));
    await (await fetch(`${url}/plants`)).text();
    application.get<IMetrics>(METRICS).increment('logins');

    const { status, body } = await scrape(`Bearer ${TOKEN}`);
    expect(status).toBe(200);
    for (const name of ['bus_message_total', 'http_server_request_duration', 'process_cpu_time_total', 'logins_total 1']) {
      expect(body).toContain(name);
    }
    expect(exporter.getMetrics()).toStrictEqual([]);

    await application.close();

    expect(exportedNames(exporter)).toEqual(
      expect.arrayContaining(['bus.message', 'bus.message.duration', 'http.server.request.duration', 'process.cpu.time', 'logins']),
    );
  });

  it.each([
    ['without a token', {}],
    ['with an undefined token', { token: undefined }],
    ['with an empty token', { token: '' }],
  ])('should start %s when there is a reader, with no route', async (_case, options) => {
    await start({ ...options, readers: [destination().reader] });
    const unknown = await fetch(`${url}/nothing`);

    for (const authorization of [undefined, `Bearer ${TOKEN}`]) {
      const { status, body } = await scrape(authorization);
      expect(status).toBe(404);
      expect(body).toBe((await unknown.clone().text()).replace('/nothing', '/metrics'));
    }
  });

  it('should serve behind the token with a reader', async () => {
    await start({ token: TOKEN, readers: [destination().reader] });

    expect((await scrape()).status).toBe(401);
    expect((await scrape(`Bearer ${TOKEN}`)).status).toBe(200);
  });

  it('should serve anyone with allowAnonymous and a reader', async () => {
    await start({ allowAnonymous: true, readers: [destination().reader] });

    expect((await scrape()).status).toBe(200);
  });

  it.each([
    ['without a token', {}],
    ['with an empty token', { token: '' }],
  ])('should not start %s and with an empty list of readers', async (_case, options) => {
    await expect(start({ ...options, readers: [] })).rejects.toThrow(
      'MetricsModule: set a token or readers, or set allowAnonymous to serve the metrics to anyone.',
    );
  });
});

describe('Readers of MetricsModule in an application without HTTP', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const start = (options: IMetricsOptions, logger?: ILogger) => {
    @Global()
    @Module({ providers: [{ provide: LOGGER, useValue: logger }], exports: [LOGGER] })
    class LoggerModule {}

    @Module({ imports: [MetricsModule.forRoot(options), ...(logger ? [LoggerModule] : [])] })
    class WorkerModule {}
    return NestFactory.createApplicationContext(WorkerModule, { logger: false, abortOnError: false });
  };

  class FailingExporter extends InMemoryMetricExporter {
    override export: InMemoryMetricExporter['export'] = (_metrics, done) => done({ code: 1, error: new Error('Refused') });
  }

  class RejectingExporter extends InMemoryMetricExporter {
    override shutdown(): Promise<void> {
      return Promise.reject(new Error('Refused'));
    }
  }

  it('should send what was recorded just before the close', async () => {
    const first = destination();
    const second = destination();
    const context = await start({ readers: [first.reader, second.reader] });
    context.get<IMetrics>(METRICS).increment('logins');

    await context.close();

    for (const { exporter } of [first, second]) expect(exportedNames(exporter)).toContain('logins');
  });

  it('should close, and send to the other readers, when an export fails', async () => {
    const { exporter, reader } = destination();
    const context = await start({ readers: [destination(new FailingExporter(AggregationTemporality.CUMULATIVE)).reader, reader] });
    context.get<IMetrics>(METRICS).increment('logins');

    await expect(context.close()).resolves.toBeUndefined();

    expect(exportedNames(exporter)).toContain('logins');
  });

  it('should close and log one warning when a reader rejects its shutdown', async () => {
    const log = vi.fn();
    const { exporter, reader } = destination();
    const context = await start({ readers: [destination(new RejectingExporter(AggregationTemporality.CUMULATIVE)).reader, reader] }, { log });
    context.get<IMetrics>(METRICS).increment('logins');

    await expect(context.close()).resolves.toBeUndefined();

    expect(log.mock.calls).toStrictEqual([['warn', 'Metric readers could not be shut down', { error: new Error('Refused') }]]);
    expect(exportedNames(exporter)).toContain('logins');
  });

  it('should warn through the console without a LOGGER', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const context = await start({ readers: [destination(new RejectingExporter(AggregationTemporality.CUMULATIVE)).reader] });
    context.get<IMetrics>(METRICS).increment('logins');

    await context.close();

    expect(warn).toHaveBeenCalledTimes(1);
  });
});

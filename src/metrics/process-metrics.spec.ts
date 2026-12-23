import 'reflect-metadata';

import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { METRICS, MetricsModule, type IMetricsOptions } from './index.js';
import type { OpenTelemetryMetrics } from './open-telemetry-metrics.js';

const NAMES = /^(# TYPE )?(process_|v8js_|nodejs_)/;

// The value of each series of a metric, by the value of its only label.
const values = (lines: string[], name: string, label?: string): Record<string, number> =>
  Object.fromEntries(
    lines.flatMap((line) => {
      const match = new RegExp(label ? `^${name}\\{${label}="([^"]*)"\\} (\\S+)$` : `^${name}() (\\S+)$`).exec(line);
      return match ? [[match[1], Number(match[2])]] : [];
    }),
  );

const cpuSeconds = () => {
  const { user, system } = process.cpuUsage();
  return { user: user / 1e6, system: system / 1e6 };
};

const loopSeconds = () => {
  const { active, idle } = performance.eventLoopUtilization();
  return { active: active / 1000, idle: idle / 1000 };
};

// Until the process has spent this much CPU time, however busy the machine is.
const work = (microseconds: number) => {
  const start = process.cpuUsage();
  let spent = start;
  do spent = process.cpuUsage(start);
  while (spent.user + spent.system < microseconds);
};

describe.each([
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
])('Process metrics of MetricsModule on %s', (_name, adapter) => {
  let app: INestApplication | undefined;
  let url: string;

  const start = async (options: Partial<IMetricsOptions> = {}) => {
    @Module({ imports: [MetricsModule.forRoot({ allowAnonymous: true, ...options })] })
    class AppModule {}
    app = await NestFactory.create(AppModule, adapter(), { logger: false, abortOnError: false });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  };

  const scrape = async () => (await (await fetch(`${url}/metrics`)).text()).split('\n');

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('should serve the CPU time, the resident memory, the V8 heap and the event loop time of the process', async () => {
    await start();

    const cpuBefore = cpuSeconds();
    const loopBefore = loopSeconds();
    const lines = await scrape();
    const cpuAfter = cpuSeconds();
    const loopAfter = loopSeconds();

    expect(lines).toEqual(
      expect.arrayContaining([
        '# TYPE process_cpu_time_total counter',
        '# TYPE process_memory_usage gauge',
        '# TYPE v8js_memory_heap_used gauge',
        '# TYPE nodejs_eventloop_time_total counter',
      ]),
    );

    const cpu = values(lines, 'process_cpu_time_total', 'cpu_mode');
    expect(Object.keys(cpu)).toStrictEqual(['user', 'system']);
    for (const mode of ['user', 'system'] as const) {
      expect(cpu[mode]).toBeGreaterThanOrEqual(cpuBefore[mode]);
      expect(cpu[mode]).toBeLessThanOrEqual(cpuAfter[mode]);
    }

    const rss = values(lines, 'process_memory_usage')[''] ?? 0;
    expect(rss).toBeGreaterThan(process.memoryUsage.rss() / 2);
    expect(rss).toBeLessThan(process.memoryUsage.rss() * 2);

    const heap = values(lines, 'v8js_memory_heap_used', 'v8js_heap_space_name');
    expect(Object.keys(heap)).toEqual(expect.arrayContaining(['new_space', 'old_space']));
    const used = Object.values(heap).reduce((sum, bytes) => sum + bytes, 0);
    expect(used).toBeGreaterThan(process.memoryUsage().heapUsed / 2);
    expect(used).toBeLessThan(process.memoryUsage().heapUsed * 2);

    const loop = values(lines, 'nodejs_eventloop_time_total', 'nodejs_eventloop_state');
    expect(Object.keys(loop)).toStrictEqual(['active', 'idle']);
    for (const state of ['active', 'idle'] as const) {
      expect(loop[state]).toBeGreaterThanOrEqual(loopBefore[state]);
      expect(loop[state]).toBeLessThanOrEqual(loopAfter[state]);
    }
  });

  it('should read them again on each scrape', async () => {
    await start();
    const read = async () => {
      const lines = await scrape();
      return {
        cpu: values(lines, 'process_cpu_time_total', 'cpu_mode'),
        loop: values(lines, 'nodejs_eventloop_time_total', 'nodejs_eventloop_state'),
      };
    };

    const first = await read();
    work(100_000);
    const second = await read();

    const total = (series: Record<string, number>) => (series.user ?? NaN) + (series.system ?? NaN);
    expect(total(second.cpu) - total(first.cpu)).toBeGreaterThanOrEqual(0.1);
    expect(second.loop.active).toBeGreaterThan((first.loop.active ?? NaN) + 0.05);
    expect(second.loop.idle).toBeGreaterThanOrEqual(first.loop.idle ?? NaN);
  });

  it('should record none of them with process: false', async () => {
    await start({ process: false });

    expect((await scrape()).filter((line) => NAMES.test(line))).toStrictEqual([]);
  });
});

it('should record the process in an application without HTTP', async () => {
  @Module({ imports: [MetricsModule.forRoot({ allowAnonymous: true })] })
  class WorkerModule {}
  const context = await NestFactory.createApplicationContext(WorkerModule, { logger: false, abortOnError: false });

  // Without HTTP there is no route to read them from.
  const output = await context.get<OpenTelemetryMetrics>(METRICS).serialize();
  await context.close();

  expect(output.split('\n').filter((line) => line.startsWith('# TYPE'))).toHaveLength(4);
});

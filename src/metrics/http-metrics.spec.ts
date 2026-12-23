import 'reflect-metadata';

import {
  Body,
  Controller,
  Get,
  Module,
  Param,
  Post,
  RequestMethod,
  Sse,
  UseGuards,
  type CanActivate,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { NEVER, startWith } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MetricsModule, type IMetricsOptions } from './index.js';

const rejectAll: CanActivate = { canActivate: () => false };

let release: () => void = () => {};
let arrived: () => void = () => {};

@Controller('orders')
class OrderController {
  @Get('slow')
  async slow() {
    arrived();
    await new Promise<void>((resolve) => (release = resolve));
    return {};
  }

  @Get('boom')
  boom() {
    throw new Error('Boom');
  }

  @Sse('events')
  events() {
    return NEVER.pipe(startWith({ data: 'placed' }));
  }

  @Get('private')
  @UseGuards(rejectAll)
  secret() {
    return {};
  }

  @Get(':id')
  async find(@Param('id') id: string) {
    if (id === 'late') await new Promise((resolve) => setTimeout(resolve, 60));
    return { id };
  }

  @Post()
  place(@Body() body: unknown) {
    return body;
  }
}

describe.each([
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
])('HTTP metrics of MetricsModule on %s', (_name, adapter) => {
  let app: INestApplication | undefined;
  let url: string;

  const start = async (options: Partial<IMetricsOptions> = {}, configure: (app: INestApplication) => void = () => {}) => {
    @Module({ imports: [MetricsModule.forRoot({ allowAnonymous: true, ...options })], controllers: [OrderController] })
    class AppModule implements NestModule {
      // A middleware of a module is a route for Express.
      configure(consumer: MiddlewareConsumer): void {
        consumer.apply((_req: unknown, _res: unknown, next: () => void) => next()).forRoutes('{*path}', { path: '{*path}', method: RequestMethod.GET });
      }
    }
    app = await NestFactory.create(AppModule, adapter(), { logger: false, abortOnError: false });
    configure(app);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  };

  const status = async (path: string, init?: RequestInit) => {
    const response = await fetch(`${url}${path}`, init);
    await response.text();
    return response.status;
  };

  const scrape = async () => (await (await fetch(`${url}/metrics`)).text()).split('\n');

  // The counts of the requests, without those of the scrapes.
  const counts = async () =>
    (await scrape())
      .filter((line) => line.startsWith('http_server_request_duration_count') && !line.includes('http_route="/metrics"'))
      .map((line) => {
        const [, labels = '', count] = /\{(.*)\} (\d+)/.exec(line) ?? [];
        return { ...Object.fromEntries([...labels.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value])), count };
      });

  const series = (method: string, code: number | undefined, route: string | undefined, count = 1) => ({
    http_request_method: method,
    ...(code === undefined ? {} : { http_response_status_code: String(code) }),
    ...(route === undefined ? {} : { http_route: route }),
    count: String(count),
  });

  afterEach(async () => {
    release();
    await app?.close();
    app = undefined;
  });

  it.each([
    ['', '/orders/:id'],
    ['/api', '/api/orders/:id'],
  ])('should record one series with the template of the route, with the prefix "%s"', async (prefix, route) => {
    await start({}, (application) => application.setGlobalPrefix(prefix));

    expect(await status(`${prefix}/orders/1`)).toBe(200);
    expect(await status(`${prefix}/orders/2?full=true`)).toBe(200);

    await vi.waitFor(async () => expect(await counts()).toStrictEqual([series('GET', 200, route, 2)]));
  });

  it('should record the duration in seconds, in the buckets of the conventions', async () => {
    await start();
    await status('/orders/late');

    const lines = (await scrape()).filter((line) => line.startsWith('http_server_request_duration') && line.includes('/orders/:id'));
    const sum = Number(lines.find((line) => line.includes('_sum'))?.split(' ').at(-1));

    expect(sum).toBeGreaterThanOrEqual(0.05);
    expect(sum).toBeLessThan(5);
    expect(lines.flatMap((line) => /le="([^"]*)"/.exec(line)?.[1] ?? [])).toStrictEqual(
      ['0.005', '0.01', '0.025', '0.05', '0.075', '0.1', '0.25', '0.5', '0.75', '1', '2.5', '5', '7.5', '10', '+Inf'],
    );
  });

  it.each([
    ['a guard rejects', '/orders/private', undefined, 'GET', 403, '/orders/private'],
    ['has a body that cannot be parsed', '/orders', '{bad', 'POST', 400, '/orders'],
    ['makes the handler throw', '/orders/boom', undefined, 'GET', 500, '/orders/boom'],
  ])('should record a request that %s', async (_case, path, body, method, code, route) => {
    await start();

    const init: RequestInit = { method, ...(body === undefined ? {} : { body, headers: { 'content-type': 'application/json' } }) };
    expect(await status(path, init)).toBe(code);

    const [recorded, ...others] = await counts();
    expect(others).toStrictEqual([]);
    // Express parses the body before it looks for a route.
    expect(recorded).toStrictEqual(series(method, code, code === 400 && _name === 'Express' ? undefined : route));
  });

  it.each([
    ['', '/nowhere'],
    ['/api', '/api/nowhere'],
    ['/api', '/nowhere'],
  ])('should record a request that matches no route without a route or its URL, with the prefix "%s": %s', async (prefix, path) => {
    await start({}, (application) => application.setGlobalPrefix(prefix));

    expect(await status(`${path}/secret-7?token=secret-8`)).toBe(404);

    await vi.waitFor(async () => expect(await counts()).toStrictEqual([series('GET', 404, undefined)]));
    expect((await scrape()).filter((line) => /nowhere|secret/.test(line))).toStrictEqual([]);
  });

  it('should record a preflight that CORS answers, never with its URL', async () => {
    await start({}, (application) => application.enableCors());

    expect(await status('/orders/1', { method: 'OPTIONS', headers: { origin: 'http://a.test', 'access-control-request-method': 'GET' } })).toBe(204);

    // @fastify/cors answers preflights in a route of its own.
    expect(await counts()).toStrictEqual([series('OPTIONS', 204, _name === 'Fastify' ? '*' : undefined)]);
  });

  it('should record once, without a status, a request whose client leaves before the answer', async () => {
    await start();
    const reached = new Promise<void>((resolve) => (arrived = resolve));
    const client = new AbortController();
    const request = fetch(`${url}/orders/slow`, { signal: client.signal }).catch(() => 'left');
    await reached;
    client.abort();
    await request;

    await vi.waitFor(async () => expect(await counts()).toStrictEqual([series('GET', undefined, '/orders/slow')]));

    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await counts()).toStrictEqual([series('GET', undefined, '/orders/slow')]);
  });

  it('should keep the status of a stream that its client closes', async () => {
    await start();
    const client = new AbortController();
    const response = await fetch(`${url}/orders/events`, { signal: client.signal });
    expect(response.status).toBe(200);
    client.abort();

    await vi.waitFor(async () => expect(await counts()).toStrictEqual([series('GET', 200, '/orders/events')]));
  });

  it('should record nothing of HTTP with http: false', async () => {
    await start({ http: false });
    await status('/orders/1');
    await status('/nowhere');

    expect((await scrape()).filter((line) => line.includes('http_'))).toStrictEqual([]);
  });
});

import 'reflect-metadata';

import { currentExecutionContext } from '@jsisques/ddd-kit/application';
import { Body, Controller, Get, Module, Post, type INestApplication, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ContextModule } from './index.js';

let seenByRootMiddleware: string | undefined;
const waiting: (() => void)[] = [];

// Holds each request until both have arrived, so the two runs overlap.
const meet = (): Promise<void> =>
  new Promise((resolve) => {
    waiting.push(resolve);
    if (waiting.length === 2) waiting.splice(0).forEach((release) => release());
  });

@Controller()
class ContextController {
  @Get('context')
  context() {
    return { context: currentExecutionContext() };
  }

  @Get('overlap')
  async overlap() {
    await meet();
    return { context: currentExecutionContext() };
  }

  @Get('excluded')
  excluded() {
    return { context: currentExecutionContext() };
  }

  @Post('body')
  async body(@Body() body: unknown) {
    await new Promise((resolve) => setImmediate(resolve));
    return { body, context: currentExecutionContext() };
  }
}

@Module({ imports: [ContextModule], controllers: [ContextController] })
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply((_req: unknown, _res: unknown, next: () => void) => {
        seenByRootMiddleware = currentExecutionContext()?.correlationId;
        next();
      })
      .forRoutes('{*path}');
  }
}

describe.each([
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
])('ContextModule on %s', (_name, adapter) => {
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, adapter(), { logger: false });
    app.setGlobalPrefix('api', { exclude: ['excluded'] });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  it('should answer a body that cannot be parsed with its correlation id', async () => {
    const response = await fetch(`${url}/api/body`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': 'bad-body' },
      body: '{bad',
    });

    expect(response.status).toBe(400);
    expect(response.headers.get('x-correlation-id')).toBe('bad-body');
  });

  it('should open the context of an application made with @nestjs/testing', async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const testApp = module.createNestApplication<INestApplication>(adapter(), { logger: false });
    await testApp.listen(0, '127.0.0.1');

    const response = await fetch(`${await testApp.getUrl()}/context`, { headers: { 'x-correlation-id': 'test-1' } });
    await testApp.close();

    expect(await response.json()).toMatchObject({ context: { correlationId: 'test-1' } });
  });

  const get = async (path: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`${url}${path}`, { headers });
    return { response, json: (await response.json()) as { context?: unknown } };
  };

  it('should run the request inside the context of its headers', async () => {
    const { response, json } = await get('/api/context', { 'x-correlation-id': 'abc-1' });

    expect(json.context).toStrictEqual({ correlationId: 'abc-1', causationId: null, userId: null, tenantId: null });
    expect(response.headers.get('x-correlation-id')).toBe('abc-1');
  });

  it('should generate a correlation id when the request has none', async () => {
    const { response, json } = await get('/api/context');
    const id = response.headers.get('x-correlation-id');

    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(json.context).toMatchObject({ correlationId: id });
  });

  it('should keep the contexts of overlapping requests apart', async () => {
    const results = await Promise.all(['one', 'two'].map((id) => get('/api/overlap', { 'x-correlation-id': id })));

    expect(results.map(({ json }) => json.context)).toMatchObject([{ correlationId: 'one' }, { correlationId: 'two' }]);
  });

  it('should keep the context after the body is read', async () => {
    const response = await fetch(`${url}/api/body`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': 'post-1' },
      body: JSON.stringify({ value: 'x'.repeat(50_000) }),
    });

    expect(await response.json()).toMatchObject({ context: { correlationId: 'post-1' } });
  });

  it.each(['/api/missing', '/missing'])('should open the context on a 404 of %s', async (path) => {
    const response = await fetch(`${url}${path}`, { headers: { 'x-correlation-id': 'lost-1' } });

    expect(response.status).toBe(404);
    expect(response.headers.get('x-correlation-id')).toBe('lost-1');
  });

  it('should open the context of a route excluded from the global prefix', async () => {
    const { json } = await get('/excluded', { 'x-correlation-id': 'out-1' });

    expect(json.context).toMatchObject({ correlationId: 'out-1' });
  });

  it('should be open already for the middleware of the root module', async () => {
    await get('/api/context', { 'x-correlation-id': 'early-1' });

    expect(seenByRootMiddleware).toBe('early-1');
  });
});

it('should start in an application without HTTP', async () => {
  @Module({ imports: [ContextModule] })
  class WorkerModule {}
  const context = await NestFactory.createApplicationContext(WorkerModule, { logger: false, abortOnError: false });

  // rxjs throws the error of a subscriber in a timer: it has to run here, where Vitest fails on an uncaught error.
  await new Promise((resolve) => setTimeout(resolve));

  await context.close();
});

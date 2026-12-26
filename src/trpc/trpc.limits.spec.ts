import 'reflect-metadata';

import { connect } from 'node:net';

import type { ILogger } from '@jsisques/ddd-kit/application';
import { Global, Injectable, Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContextModule } from '../context/index.js';
import { LOGGER, trpc, TrpcModule } from './index.js';

const down = new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 's3cret host' });
const touched = vi.fn<() => void>();

@Injectable()
class LimitsRouter {
  readonly router = trpc.router({
    down: trpc.publicProcedure.query((): string => {
      throw down;
    }),
    touch: trpc.publicProcedure.mutation(() => touched()),
    concatenated: trpc.publicProcedure.concat(trpc.publicProcedure).subscription(async function* () {
      yield await Promise.resolve(1);
    }),
    endless: trpc.publicProcedure.subscription(async function* () {
      while (true) {
        yield 'x'.repeat(1 << 20);
        await new Promise((resolve) => setImmediate(resolve));
      }
    }),
  });
}

@Injectable()
class FormattedRouter {
  readonly router = trpc.router({
    formatted: trpc.publicProcedure.errors(({ shape }) => ({ ...shape, extra: true })).query(() => 'ok'),
  });
}

const log = vi.fn<ILogger['log']>();

@Global()
@Module({ providers: [{ provide: LOGGER, useValue: { log } }], exports: [LOGGER] })
class LoggerModule {}

const appModule = (maxSubscriptionMs: number) => {
  @Module({
    imports: [
      LoggerModule,
      ContextModule,
      TrpcModule.forRoot({ routers: { limits: LimitsRouter }, maxBatchSize: 1, maxSubscriptions: 1, maxSubscriptionMs, allowAnonymous: true }),
    ],
    providers: [LimitsRouter],
  })
  class AppModule {}
  return AppModule;
};

@Module({
  imports: [ContextModule, TrpcModule.forRoot({ routers: { notes: FormattedRouter }, maxBatchSize: 1, maxSubscriptions: 1, allowAnonymous: true })],
  providers: [FormattedRouter],
})
class FormattedModule {}

describe.each([
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
])('Limits of TrpcModule on %s', (_name, adapter) => {
  let app: INestApplication | undefined;
  let url: string;

  const start = async (maxSubscriptionMs = 200) => {
    app = await NestFactory.create(appModule(maxSubscriptionMs), adapter(), { logger: false, abortOnError: false });
    await app.listen(0, '127.0.0.1');
    url = `${await app.getUrl()}/trpc`;
    return app;
  };

  // A client that opens a subscription and never reads it.
  const stall = () => {
    const socket = connect(Number(new URL(url).port), '127.0.0.1').pause();
    socket.on('error', () => {});
    socket.write('GET /trpc/limits.endless HTTP/1.1\r\nHost: localhost\r\n\r\n');
    return socket;
  };

  beforeEach(() => {
    log.mockClear();
    touched.mockClear();
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  // `compile` creates the providers before there is an adapter.
  it('should serve an application of @nestjs/testing', async () => {
    const testing = await Test.createTestingModule({ imports: [appModule(200)] }).compile();
    const created: INestApplication = testing.createNestApplication(adapter(), { logger: false });
    app = created;
    await created.listen(0, '127.0.0.1');
    const headers = { 'content-type': 'application/json' };
    const response = await fetch(`${await created.getUrl()}/trpc/limits.touch`, { method: 'POST', headers });

    expect(response.status).toBe(200);
    expect(touched).toHaveBeenCalledOnce();
  });

  it('should log the 5xx of every request, also when they throw the same TRPCError', async () => {
    await start();
    await fetch(`${url}/limits.down`);
    await fetch(`${url}/limits.down`);

    expect(log).toHaveBeenCalledTimes(2);
  });

  it('should not start with a procedure that replaces the errors of the kit', async () => {
    const created: INestApplication = await NestFactory.create(FormattedModule, adapter(), { logger: false, abortOnError: false });

    await expect(created.init()).rejects.toThrow(
      'TrpcModule: remove errors() from the procedure "notes.formatted": it replaces the errors of the kit, which hide the internals.',
    );
  });

  it('should count once a subscription built with concat', async () => {
    await start();
    const response = await fetch(`${url}/limits.concatenated`);

    expect(await response.text()).not.toContain('Too many subscriptions');
  });

  it('should close after maxSubscriptionMs the connection of a client that does not read', async () => {
    const started = await start();
    const socket = stall();
    try {
      await vi.waitFor(async () => expect(await connections(started)).toBe(1));
      await vi.waitFor(async () => expect(await connections(started)).toBe(0), { timeout: 3000 });
    } finally {
      socket.destroy();
    }
  });

  it('should shut down with a client that does not read', async () => {
    const started = await start(60_000);
    const socket = stall();
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      app = undefined;
      const closed = started.close().then(() => 'closed');
      expect(await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 3000, 'still open'))])).toBe('closed');
    } finally {
      socket.destroy();
    }
  });

  it.each([
    ['APPLICATION/JSON; charset=utf-8', 200, 1],
    ['application/json-patch+json', 415, 0],
  ])('should answer an empty body of %s with %i', async (contentType, status, calls) => {
    await start();
    const response = await fetch(`${url}/limits.touch`, { method: 'POST', headers: { 'content-type': contentType } });

    expect(response.status).toBe(status);
    expect(touched).toHaveBeenCalledTimes(calls);
  });
});

const connections = (app: INestApplication): Promise<number> =>
  new Promise((resolve, reject) => {
    app.getHttpServer().getConnections((error: Error | null, count: number) => (error ? reject(error) : resolve(count)));
  });

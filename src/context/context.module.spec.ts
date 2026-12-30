import 'reflect-metadata';

import {
  Command,
  currentExecutionContext,
  Query,
  type ICommandBus,
  type ICommandHandler,
  type IEventBus,
  type IEventHandler,
  type IExecutionContext,
  type IQueryBus,
  type IQueryHandler,
} from '@jsisques/ddd-kit/application';
import { DomainEvent, generateEventMetadata } from '@jsisques/ddd-kit/domain';
import {
  Body,
  Controller,
  Get,
  Inject,
  Module,
  Post,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { COMMAND_BUS, CommandHandler, CqrsModule, EVENT_BUS, EventHandler, QUERY_BUS, QueryHandler } from '../cqrs/index.js';
import { ContextModule, setPrincipal } from './index.js';

let seenByRootMiddleware: string | undefined;
const waiting: (() => void)[] = [];

// Holds each request until both have arrived, so the two runs overlap.
const meet = (): Promise<void> =>
  new Promise((resolve) => {
    waiting.push(resolve);
    if (waiting.length === 2) waiting.splice(0).forEach((release) => release());
  });

// Takes `Authorization: <user>.<tenant>` as an authenticated principal.
class PrincipalGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { authorization } = context.switchToHttp().getRequest<{ headers: { authorization?: string } }>().headers;
    await new Promise((resolve) => setImmediate(resolve));
    if (authorization) {
      const [userId = '', tenantId = null] = authorization.split('.');
      setPrincipal({ userId, tenantId });
    }
    return true;
  }
}

class Placed extends DomainEvent<undefined> {
  static readonly EVENT_NAME = 'placed';
}

const placed = () =>
  new Placed(generateEventMetadata({ occurredAt: new Date(), aggregateId: 'o-1', aggregateType: 'Order', aggregateVersion: 1 }), undefined);

class Place extends Command<unknown> {}
class WhoAmI extends Query<unknown> {}
class Impersonate extends Command<void> {}

const seenByEvent: (IExecutionContext | undefined)[] = [];

@EventHandler(Placed)
class OnPlaced implements IEventHandler<Placed> {
  readonly handle = async () => {
    seenByEvent.push(currentExecutionContext());
  };
}

@CommandHandler(Place)
class PlaceHandler implements ICommandHandler<Place> {
  constructor(@Inject(EVENT_BUS) private readonly events: IEventBus) {}

  readonly execute = async () => {
    await this.events.publish([placed()]);
    return currentExecutionContext();
  };
}

@QueryHandler(WhoAmI)
class WhoAmIHandler implements IQueryHandler<WhoAmI> {
  readonly execute = async () => currentExecutionContext();
}

@CommandHandler(Impersonate)
class ImpersonateHandler implements ICommandHandler<Impersonate> {
  readonly execute = async () => setPrincipal({ userId: 'other', tenantId: null });
}

@Controller()
class ContextController {
  constructor(
    @Inject(COMMAND_BUS) private readonly commands: ICommandBus,
    @Inject(QUERY_BUS) private readonly queries: IQueryBus,
  ) {}

  @Get('messages')
  async messages() {
    return { command: await this.commands.dispatch(new Place()), query: await this.queries.ask(new WhoAmI()) };
  }

  @Get('impersonate')
  async impersonate() {
    const error = await this.commands.dispatch(new Impersonate()).catch((reason: unknown) => (reason as Error).message);
    return { error, context: currentExecutionContext() };
  }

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

@Module({
  imports: [ContextModule, CqrsModule.forRoot({ observability: false })],
  controllers: [ContextController],
  providers: [{ provide: APP_GUARD, useClass: PrincipalGuard }, OnPlaced, PlaceHandler, WhoAmIHandler, ImpersonateHandler],
})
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

  it('should give the handler, and the messages it sends, the principal that a guard sets', async () => {
    const headers = { authorization: 'user-1.acme', 'x-correlation-id': 'auth-1' };
    const principal = { correlationId: 'auth-1', userId: 'user-1', tenantId: 'acme' };
    seenByEvent.length = 0;

    expect((await get('/api/context', headers)).json.context).toStrictEqual({ ...principal, causationId: null });
    expect((await get('/api/messages', headers)).json).toMatchObject({ command: principal, query: principal });
    expect(seenByEvent).toMatchObject([{ userId: 'user-1', tenantId: 'acme' }]);
  });

  it('should take no user or tenant from a header', async () => {
    const names = ['user-id', 'x-user-id', 'userid', 'tenant-id', 'x-tenant-id', 'tenantid'];
    const forged = Object.fromEntries([...names.map((name) => [name, 'admin']), ['baggage', 'userId=admin,tenantId=admin']]);

    expect((await get('/api/context', forged)).json.context).toMatchObject({ userId: null, tenantId: null });
    expect((await get('/api/context', { ...forged, authorization: 'user-1' })).json.context).toMatchObject({
      userId: 'user-1',
      tenantId: null,
    });
  });

  it('should keep the principals of overlapping requests apart', async () => {
    const results = await Promise.all(['user-1.acme', 'user-2.other'].map((authorization) => get('/api/overlap', { authorization })));

    expect(results.map(({ json }) => json.context)).toMatchObject([
      { userId: 'user-1', tenantId: 'acme' },
      { userId: 'user-2', tenantId: 'other' },
    ]);
  });

  it('should keep an anonymous request without the principal of the one it overlaps', async () => {
    const results = await Promise.all([{ authorization: 'user-1.acme' }, {}].map((headers) => get('/api/overlap', headers)));

    expect(results.map(({ json }) => json.context)).toMatchObject([
      { userId: 'user-1', tenantId: 'acme' },
      { userId: null, tenantId: null },
    ]);
  });

  it('should reject a principal set while a message is handled, and keep the one of the request', async () => {
    const { json } = await get('/api/impersonate', { authorization: 'user-1.acme' });

    expect(json).toMatchObject({
      error: expect.stringContaining('setPrincipal: call it in a request'),
      context: { userId: 'user-1', tenantId: 'acme' },
    });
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

it('should reject a principal set outside a request', () => {
  expect(() => setPrincipal({ userId: 'user-1', tenantId: null })).toThrow('setPrincipal: call it in a request');
});

it('should start in an application without HTTP', async () => {
  @Module({ imports: [ContextModule] })
  class WorkerModule {}
  const context = await NestFactory.createApplicationContext(WorkerModule, { logger: false, abortOnError: false });

  // rxjs throws the error of a subscriber in a timer: it has to run here, where Vitest fails on an uncaught error.
  await new Promise((resolve) => setTimeout(resolve));

  await context.close();
});

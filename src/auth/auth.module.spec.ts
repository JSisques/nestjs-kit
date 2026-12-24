import 'reflect-metadata';

import {
  Command,
  Query,
  runWithMessage,
  type ICommandBus,
  type ICommandHandler,
  type IEventBus,
  type IEventHandler,
  type IQueryBus,
  type IQueryHandler,
} from '@jsisques/ddd-kit/application';
import { DomainEvent, generateEventMetadata } from '@jsisques/ddd-kit/domain';
import type { IMcpTool } from '@jsisques/ddd-kit/mcp';
import { UnauthenticatedException, type IAuthenticator, type IAuthorizer } from '@jsisques/ddd-kit/transport';
import { Body, Controller, Get, Inject, Module, Post, type INestApplication, type Provider } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { Query as GraphqlQuery, Resolver } from '@nestjs/graphql';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ContextModule, setPrincipal } from '../context/index.js';
import { COMMAND_BUS, CommandHandler, CqrsModule, EVENT_BUS, EventHandler, QUERY_BUS, QueryHandler } from '../cqrs/index.js';
import { GraphqlModule } from '../graphql/index.js';
import { HealthModule } from '../health/index.js';
import { AUTHENTICATOR, McpModule, McpTool } from '../mcp/index.js';
import { MetricsModule } from '../metrics/index.js';
import {
  AuthModule,
  AUTHORIZER,
  CurrentPrincipal,
  currentPrincipal,
  Public,
  RequirePermissions,
  type IAuthOptions,
  type ICurrentPrincipal,
} from './index.js';

const seenTokens: string[] = [];

// Takes tokens as `<prefix>-<user>.<tenant>`, so that the token of one credential is not valid for another.
const authenticatorOf = (prefix: string): IAuthenticator => ({
  authenticate: async (token) => {
    seenTokens.push(token);
    await new Promise((resolve) => setImmediate(resolve));
    if (token === 'down') throw new Error('s3cret key server');
    if (token === 'nobody') return undefined as never;
    if (token === 'no-tenant') return { userId: 'ana' } as never;
    if (!token.startsWith(`${prefix}-`)) throw new UnauthenticatedException();
    const [userId = '', tenantId = null] = token.slice(prefix.length + 1).split('.');
    return { userId, tenantId };
  },
});

const asked: unknown[] = [];
const authorizer: IAuthorizer = {
  can: async (userId, tenantId, permission) => {
    asked.push([userId, tenantId, permission]);
    if (userId === 'unlucky') throw new Error('s3cret role server');
    return userId === 'admin' || permission === 'orders.read';
  },
};

class WhoAmI extends Query<unknown> {}

@QueryHandler(WhoAmI)
class WhoAmIHandler implements IQueryHandler<WhoAmI> {
  readonly execute = async () => currentPrincipal() ?? null;
}

class Placed extends DomainEvent {
  static readonly EVENT_NAME = 'placed';

  constructor() {
    super(generateEventMetadata({ occurredAt: new Date(), aggregateId: 'o-1', aggregateType: 'Order', aggregateVersion: 1 }));
  }
}

class Place extends Command<unknown> {}

const seenByEvent: unknown[] = [];

@EventHandler(Placed)
class OnPlaced implements IEventHandler<Placed> {
  readonly handle = async () => void seenByEvent.push(currentPrincipal());
}

@CommandHandler(Place)
class PlaceHandler implements ICommandHandler<Place> {
  constructor(@Inject(EVENT_BUS) private readonly events: IEventBus) {}

  readonly execute = async () => {
    await this.events.publish([new Placed()]);
    return currentPrincipal();
  };
}

@McpTool()
class WhoAmITool implements IMcpTool {
  readonly name = 'who-am-i';
  readonly description = 'Tells who calls';
  createMessage(): WhoAmI {
    return new WhoAmI();
  }
}

let runs = 0;

@Controller()
class UsersController {
  constructor(
    @Inject(QUERY_BUS) private readonly queries: IQueryBus,
    @Inject(COMMAND_BUS) private readonly commands: ICommandBus,
  ) {}

  @Post('place')
  async place(@CurrentPrincipal() principal: ICurrentPrincipal, @Body() body: unknown) {
    runs++;
    return { body, route: principal, handler: await this.commands.dispatch(new Place()) };
  }

  @Get('me')
  async me(@CurrentPrincipal() principal: ICurrentPrincipal) {
    runs++;
    return { route: principal, handler: await this.queries.ask(new WhoAmI()) };
  }

  @Get('as-other')
  asOther() {
    const context = { correlationId: 'c', causationId: null, userId: 'other', tenantId: null };
    return runWithMessage({ context, messageId: null }, () => ({ principal: currentPrincipal() ?? null }));
  }

  @Public()
  @Get('open')
  open(@CurrentPrincipal() principal: ICurrentPrincipal | undefined) {
    return { principal: principal ?? null };
  }
}

@RequirePermissions('orders.read')
@Controller('orders')
class OrdersController {
  @Get()
  list() {
    runs++;
    return {};
  }

  @RequirePermissions('orders.write')
  @RequirePermissions('orders.delete')
  @Get('purge')
  purge() {
    runs++;
    return {};
  }

  @Public()
  @Get('open')
  open() {
    runs++;
    return {};
  }
}

@RequirePermissions('orders.write')
abstract class BaseController {
  @Get()
  list() {
    runs++;
    return {};
  }
}

@Public()
@Controller('inherited')
class InheritedController extends BaseController {}

const both: IAuthOptions['credentials'] = { session: { authenticator: 'SESSIONS', cookie: 'sid' }, api: { authenticator: 'API' } };
const sessions = { provide: 'SESSIONS', useValue: authenticatorOf('web') };
const api = { provide: 'API', useValue: authenticatorOf('api') };
const permissions = { provide: AUTHORIZER, useValue: authorizer };
const mcp = { provide: AUTHENTICATOR, useValue: authenticatorOf('mcp') };

const appModule = ({ credentials = both, providers = [sessions, api, permissions, mcp], context = true, allowAnonymous = false }: {
  credentials?: IAuthOptions['credentials'];
  providers?: Provider[];
  context?: boolean;
  allowAnonymous?: boolean;
} = {}) => {
  @Module({ providers })
  class IdentityModule {}

  @Module({
    imports: [
      ...(context ? [ContextModule] : []),
      CqrsModule.forRoot({ observability: false }),
      IdentityModule,
      AuthModule.forRoot({ credentials }),
      McpModule.forRoot({ server: { name: 'shop', version: '1.0.0' }, allowAnonymous }),
    ],
    controllers: [UsersController, OrdersController, InheritedController],
    providers: [WhoAmIHandler, WhoAmITool, PlaceHandler, OnPlaced],
  })
  class AppModule {}
  return AppModule;
};

const adapters = [
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
] as const;

describe.each(adapters)('AuthModule on %s', (_name, adapter) => {
  let app: INestApplication | undefined;
  let url: string;

  const start = async (module: object = appModule()) => {
    app = await NestFactory.create(module as never, adapter(), { logger: false, abortOnError: false });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  };

  const get = async (path: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`${url}${path}`, { headers });
    return { status: response.status, challenge: response.headers.get('www-authenticate'), json: (await response.json()) as unknown };
  };

  const callTool = async (headers: Record<string, string>) => {
    const response = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'who-am-i', arguments: {} } }),
    });
    if (response.status !== 200) return { status: response.status };
    const { result } = (await response.json()) as { result: { content: { text: string }[] } };
    return { status: 200, principal: JSON.parse(result.content[0]?.text ?? '') as unknown };
  };

  beforeEach(() => {
    seenTokens.length = 0;
    asked.length = 0;
    seenByEvent.length = 0;
    runs = 0;
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it.each([
    ['the session', { cookie: 'theme=dark; sid=web-ana.acme; lang=es' }, { userId: 'ana', tenantId: 'acme', credential: 'session' }],
    ['the token', { authorization: 'Bearer api-ana' }, { userId: 'ana', tenantId: null, credential: 'api' }],
    ['an encoded cookie', { cookie: 'sid=web-ana%2Eacme' }, { userId: 'ana', tenantId: 'acme', credential: 'session' }],
    ['an authenticator that leaves the tenant out', { cookie: 'sid=no-tenant' }, { userId: 'ana', tenantId: null, credential: 'session' }],
    ['a cleared cookie and the token', { cookie: 'sid=', authorization: 'Bearer api-ana' }, { userId: 'ana', tenantId: null, credential: 'api' }],
  ])('should tell the route, and the handlers it calls, the user and credential of %s', async (_case, headers, principal) => {
    await start();

    expect(await get('/me', headers)).toMatchObject({ status: 200, json: { route: principal, handler: principal } });
  });

  // Sends the body after the headers, so that the guard and the parser do not find it whole.
  const place = async (headers: Record<string, string>) => {
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new TextEncoder().encode('{"sku":'));
        await new Promise((resolve) => setTimeout(resolve, 20));
        controller.enqueue(new TextEncoder().encode('"pot"}'));
        controller.close();
      },
    });
    const init = { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body, duplex: 'half' };
    const response = await fetch(`${url}/place`, init as RequestInit);
    return { status: response.status, json: (await response.json()) as unknown };
  };

  it.each([
    ['a session', { cookie: 'sid=web-ana.acme' }, { userId: 'ana', tenantId: 'acme', credential: 'session' }],
    ['a principal without a tenant', { cookie: 'sid=no-tenant' }, { userId: 'ana', tenantId: null, credential: 'session' }],
  ])('should tell a POST with a body, and its command and event handlers, the user and credential of %s', async (_case, headers, principal) => {
    await start();

    expect(await place(headers)).toStrictEqual({ status: 201, json: { body: { sku: 'pot' }, route: principal, handler: principal } });
    expect(seenByEvent).toStrictEqual([principal]);
  });

  it('should answer 401 to a POST with a body and no credential, and not run the route', async () => {
    await start();

    expect((await place({})).status).toBe(401);
    expect(runs).toBe(0);
  });

  it.each([
    ['no credential', {}, 'Bearer'],
    ['another scheme', { authorization: 'Basic dXNlcg==' }, 'Bearer error="invalid_token"'],
    ['a rejected token', { authorization: 'Bearer expired' }, 'Bearer error="invalid_token"'],
    ['the token of the MCP', { authorization: 'Bearer mcp-ana' }, 'Bearer error="invalid_token"'],
    ['a session sent as a token', { authorization: 'Bearer web-ana' }, 'Bearer error="invalid_token"'],
    ['a rejected session', { cookie: 'sid=expired' }, 'Bearer'],
    ['a cookie with a similar name', { cookie: 'xsid=web-ana; sid2=web-ana' }, 'Bearer'],
    ['a broken encoding', { cookie: 'sid=%E0%A4%A' }, 'Bearer'],
    ['an authenticator that resolves to nothing', { cookie: 'sid=nobody' }, 'Bearer'],
    ['an authenticator that resolves without a user', { cookie: 'sid=web-' }, 'Bearer'],
  ])('should answer 401 to %s, and not run the route', async (_case, headers, challenge) => {
    await start();

    expect(await get('/me', headers as Record<string, string>)).toMatchObject({ status: 401, challenge });
    expect(runs).toBe(0);
  });

  it('should not try the token when the session is rejected, nor say that it is invalid', async () => {
    await start();

    expect(await get('/me', { cookie: 'sid=expired', authorization: 'Bearer api-ana' })).toMatchObject({ status: 401, challenge: 'Bearer' });
    expect(seenTokens).toStrictEqual(['expired']);
  });

  it('should send no challenge when no credential is a token', async () => {
    await start(appModule({ credentials: { session: { authenticator: 'SESSIONS', cookie: 'sid' } } }));

    expect(await get('/me')).toMatchObject({ status: 401, challenge: null });
  });

  it('should answer 500 without the cause when the authenticator is down', async () => {
    await start();

    const { status, json } = await get('/me', { cookie: 'sid=down' });
    expect(status).toBe(500);
    expect(JSON.stringify(json)).not.toContain('s3cret');
    expect(runs).toBe(0);
  });

  it('should open a public route to anyone, without a principal', async () => {
    await start();

    expect(await get('/open')).toMatchObject({ status: 200, json: { principal: null } });
    expect(await get('/open', { cookie: 'sid=expired' })).toMatchObject({ status: 200, json: { principal: null } });
  });

  it('should run a route only for a user with every permission, those of the class included', async () => {
    await start();
    const ana = { cookie: 'sid=web-ana.acme' };

    expect((await get('/orders', ana)).status).toBe(200);
    expect((await get('/orders/purge', ana)).status).toBe(403);
    expect(runs).toBe(1);

    asked.length = 0;
    expect((await get('/orders/purge', { cookie: 'sid=web-admin.acme' })).status).toBe(200);
    expect(asked).toStrictEqual(['orders.read', 'orders.delete', 'orders.write'].map((permission) => ['admin', 'acme', permission]));
  });

  it('should not open a route that needs a permission', async () => {
    await start();

    expect((await get('/orders/open')).status).toBe(401);
    expect(runs).toBe(0);
  });

  it('should keep the permissions of a base controller', async () => {
    await start();

    expect((await get('/inherited')).status).toBe(401);
    expect((await get('/inherited', { cookie: 'sid=web-ana' })).status).toBe(403);
    expect(runs).toBe(0);
  });

  it('should close a route that needs a permission when there is no authorizer', async () => {
    await start(appModule({ providers: [sessions, api, mcp] }));

    expect((await get('/orders', { cookie: 'sid=web-admin' })).status).toBe(500);
    expect(runs).toBe(0);
  });

  it('should answer 500 without the cause when the authorizer is down, and not run the route', async () => {
    await start();

    const { status, json } = await get('/orders', { cookie: 'sid=web-unlucky' });
    expect(status).toBe(500);
    expect(JSON.stringify(json)).not.toContain('s3cret');
    expect(runs).toBe(0);
  });

  it('should leave the probes open and /metrics to its own token', async () => {
    @Module({ imports: [appModule(), HealthModule.forRoot(), MetricsModule.forRoot({ token: 'scrape' })] })
    class ObservedModule {}
    await start(ObservedModule);
    const status = async (path: string, headers = {}) => (await fetch(`${url}${path}`, { headers })).status;

    expect(await status('/health/live')).toBe(200);
    expect(await status('/health/ready')).toBe(200);
    expect(await status('/metrics', { authorization: 'Bearer scrape' })).toBe(200);
    expect(await status('/metrics', { cookie: 'sid=web-ana' })).toBe(401);
    expect(seenTokens).toStrictEqual([]);
  });

  it('should leave /mcp to its own authenticator, and tell its tools that the credential is mcp', async () => {
    await start();

    expect(await callTool({ authorization: 'Bearer mcp-ana.acme' })).toStrictEqual({
      status: 200,
      principal: { userId: 'ana', tenantId: 'acme', credential: 'mcp' },
    });
    expect(await callTool({ authorization: 'Bearer api-ana' })).toStrictEqual({ status: 401 });
    expect(await callTool({ cookie: 'sid=web-ana' })).toStrictEqual({ status: 401 });
  });

  it('should give an anonymous call of /mcp no principal, not even with a session', async () => {
    await start(appModule({ allowAnonymous: true }));

    expect(await callTool({ cookie: 'sid=web-ana' })).toStrictEqual({ status: 200, principal: null });
  });

  it('should keep the credentials of overlapping requests apart', async () => {
    await start();
    const results = await Promise.all([
      get('/me', { cookie: 'sid=web-ana' }),
      get('/me', { authorization: 'Bearer api-ana' }),
      callTool({ authorization: 'Bearer mcp-ana' }),
    ]);

    expect(results).toMatchObject([
      { json: { handler: { credential: 'session' } } },
      { json: { handler: { credential: 'api' } } },
      { principal: { credential: 'mcp' } },
    ]);
  });

  it('should not give the credential of the request to a message that runs as another user', async () => {
    await start();

    expect((await get('/as-other', { cookie: 'sid=web-ana' })).json).toStrictEqual({ principal: null });
  });

  it('should tell the principal that a guard of the application sets, without a credential, also to an anonymous call of /mcp', async () => {
    const canActivate = () => {
      // Without a tenant, as a guard with loose types can do.
      setPrincipal({ userId: 'ana' } as never);
      return true;
    };
    @Module({
      imports: [
        ContextModule,
        CqrsModule.forRoot({ observability: false }),
        McpModule.forRoot({ server: { name: 'shop', version: '1.0.0' }, allowAnonymous: true }),
      ],
      controllers: [UsersController],
      providers: [WhoAmIHandler, WhoAmITool, PlaceHandler, OnPlaced, { provide: APP_GUARD, useValue: { canActivate } }],
    })
    class OwnGuardModule {}
    await start(OwnGuardModule);

    const principal = { userId: 'ana', tenantId: null, credential: null };
    expect((await get('/me')).json).toStrictEqual({ route: principal, handler: principal });
    expect((await place({})).json).toMatchObject({ handler: principal });
    expect(seenByEvent).toStrictEqual([principal]);
    expect(await callTool({})).toStrictEqual({ status: 200, principal });
  });

  it.each([
    ['credentials', { credentials: {} }, 'AuthModule: set at least one credential.'],
    ['an authenticator', { providers: [sessions, mcp] }, 'AuthModule: no module provides the authenticator of "api".'],
    ['ContextModule', { context: false }, 'AuthModule: import ContextModule in the root module.'],
    [
      'different places for its credentials',
      { credentials: { one: { authenticator: 'API' }, two: { authenticator: 'SESSIONS' } } },
      'AuthModule: "one" and "two" read the same place of the request.',
    ],
  ])('should not start without %s', async (_case, options, message) => {
    await expect((async () => start(appModule(options)))()).rejects.toThrow(message);
  });
});

it('should know no principal outside a request', () => {
  expect(currentPrincipal()).toBeUndefined();
});

it('should reject the resolvers of GraphQL that are not public', async () => {
  @Resolver()
  class OrdersResolver {
    @GraphqlQuery(() => String)
    closed() {
      runs++;
      return 'closed';
    }

    @Public()
    @GraphqlQuery(() => String)
    open() {
      return 'open';
    }
  }
  @Module({ imports: [appModule(), GraphqlModule.forRoot({ maxComplexity: 10, autoSchemaFile: true })], providers: [OrdersResolver] })
  class GraphqlAppModule {}

  const app = await NestFactory.create(GraphqlAppModule, new ExpressAdapter(), { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  const ask = async (query: string) => {
    const headers = { 'content-type': 'application/json', cookie: 'sid=web-ana' };
    const response = await fetch(`${await app.getUrl()}/graphql`, { method: 'POST', headers, body: JSON.stringify({ query }) });
    return (await response.json()) as { data: unknown; errors?: unknown[] };
  };
  runs = 0;

  const closed = await ask('{ closed }');
  expect(closed.data).toBeNull();
  expect(closed.errors).toHaveLength(1);
  expect(runs).toBe(0);
  expect(await ask('{ open }')).toStrictEqual({ data: { open: 'open' } });
  await app.close();
});

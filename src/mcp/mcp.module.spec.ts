import 'reflect-metadata';

import { Command, currentExecutionContext, Query, type ICommandHandler, type ILogger, type IQueryHandler } from '@jsisques/ddd-kit/application';
import { DomainException } from '@jsisques/ddd-kit/domain';
import type { IMcpTool } from '@jsisques/ddd-kit/mcp';
import { UnauthenticatedException, type IAuthenticator, type IAuthorizer } from '@jsisques/ddd-kit/transport';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { Global, Injectable, Module, Scope, VersioningType, type INestApplication, type Provider } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AUTHORIZER, RequirePermissions } from '../auth/index.js';
import { ContextModule, setPrincipal } from '../context/index.js';
import { CommandHandler, CqrsModule, QueryHandler } from '../cqrs/index.js';
import { HttpErrorsModule } from '../http/index.js';
import { AUTHENTICATOR, LOGGER, McpModule, McpTool, type IMcpOptions } from './index.js';

class PlaceOrder extends Command<string> {
  constructor(readonly sku: string) {
    super();
  }
}

class WhoAmI extends Query<unknown> {}

class OutOfStock extends DomainException {
  constructor() {
    super('OUT_OF_STOCK', 'No pots left');
  }
}

const placed: string[] = [];

@CommandHandler(PlaceOrder)
class PlaceOrderHandler implements ICommandHandler<PlaceOrder> {
  execute({ sku }: PlaceOrder): Promise<string> {
    if (sku === 'none') return Promise.reject(new OutOfStock());
    if (sku === 'broken') return Promise.reject(new Error('s3cret host'));
    placed.push(sku);
    return Promise.resolve(`order-${sku}`);
  }
}

@QueryHandler(WhoAmI)
class WhoAmIHandler implements IQueryHandler<WhoAmI> {
  async execute(): Promise<unknown> {
    // Lets overlapping requests interleave.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const context = currentExecutionContext();
    return { userId: context?.userId, tenantId: context?.tenantId, correlationId: context?.correlationId };
  }
}

const inputSchema = { type: 'object' as const, properties: { sku: { type: 'string' } }, required: ['sku'] };

@McpTool()
class PlaceOrderTool implements IMcpTool<string> {
  readonly name = 'place-order';
  readonly description = 'Places an order';
  readonly inputSchema = inputSchema;
  createMessage(input: unknown): PlaceOrder {
    return new PlaceOrder((input as { sku: string }).sku);
  }
}

const usersSeenByTool: (string | null | undefined)[] = [];

@McpTool()
class WhoAmITool implements IMcpTool {
  readonly name = 'who-am-i';
  readonly description = 'Tells who calls';
  createMessage(): WhoAmI {
    usersSeenByTool.push(currentExecutionContext()?.userId);
    return new WhoAmI();
  }
}

@Module({ providers: [PlaceOrderTool, PlaceOrderHandler, { provide: 'ALIAS', useExisting: PlaceOrderTool }] })
class OrdersModule {}

@Module({ providers: [WhoAmITool, WhoAmIHandler] })
class UsersModule {}

const authenticator: IAuthenticator = {
  authenticate: (token) => {
    if (token === 'down') return Promise.reject(new Error('s3cret key server'));
    const [userId = '', tenantId = null] = token.split('.');
    if (!userId.startsWith('user')) return Promise.reject(new UnauthenticatedException());
    return Promise.resolve({ userId, tenantId });
  },
};

@Module({ providers: [{ provide: AUTHENTICATOR, useValue: authenticator }] })
class IdentityModule {}

const logged: { level: string; message: string; fields: Record<string, unknown> }[] = [];
const fakeLogger: ILogger = { log: (level, message, fields = {}) => void logged.push({ level, message, fields }) };

@Global()
@Module({ providers: [{ provide: LOGGER, useValue: fakeLogger }], exports: [LOGGER] })
class LoggerModule {}

const server = { name: 'shop', version: '1.2.3' };

const appModule = ({ options = {}, imports = [IdentityModule], providers = [], logger = LoggerModule }: {
  options?: Partial<IMcpOptions>;
  imports?: NonNullable<Parameters<typeof Module>[0]['imports']>;
  providers?: Provider[];
  logger?: typeof LoggerModule | undefined;
} = {}) => {
  @Module({
    imports: [logger, CqrsModule.forRoot({ observability: false }), OrdersModule, UsersModule, ...imports, McpModule.forRoot({ server, ...options })],
    providers,
  })
  class AppModule {}
  return AppModule;
};

const adapters = [
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
] as const;

describe.each(adapters)('McpModule on %s', (_name, adapter) => {
  let app: INestApplication | undefined;
  let url: string;

  const start = async (module: object = appModule(), configure: (app: INestApplication) => void = () => {}) => {
    app = await NestFactory.create(module as never, adapter(), { logger: false, abortOnError: false });
    configure(app);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  };

  const connect = async (token?: string, path = '/mcp') => {
    const client = new Client({ name: 'test', version: '1.0.0' });
    const headers: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` };
    const transport = new StreamableHTTPClientTransport(new URL(path, url), { requestInit: { headers } });
    await client.connect(transport as Transport);
    return client;
  };

  const post = (body: unknown, headers: Record<string, string> = {}, path = '/mcp') =>
    fetch(`${url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(2000),
    });

  const call = (name: string, args: Record<string, unknown> = {}) => ({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });

  const placeOrder = call('place-order', { sku: 'pot' });
  const text = (content: unknown) => (content as { text: string }[])[0]?.text ?? '';

  beforeEach(() => {
    placed.length = 0;
    usersSeenByTool.length = 0;
    logged.length = 0;
    authorizer.can.mockClear();
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('should list the tools of every module once, and run the command or query of the one called', async () => {
    await start();
    const client = await connect('user-1.acme');

    expect(client.getServerVersion()).toStrictEqual(server);
    expect((await client.listTools()).tools).toStrictEqual([
      { name: 'place-order', description: 'Places an order', inputSchema },
      { name: 'who-am-i', description: 'Tells who calls', inputSchema: { type: 'object' } },
    ]);
    expect(await client.callTool({ name: 'place-order', arguments: { sku: 'pot' } })).toStrictEqual({
      content: [{ type: 'text', text: '"order-pot"' }],
    });
    expect(placed).toStrictEqual(['pot']);
    await client.close();
  });

  it('should answer JSON to a request on its own, without a session', async () => {
    await start();

    const response = await post(placeOrder, { authorization: 'Bearer user-1' });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('mcp-session-id')).toBeNull();
    expect(await response.json()).toStrictEqual({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '"order-pot"' }] } });
  });

  it.each([
    { method: 'notifications/initialized' },
    { method: 'notifications/cancelled', params: { requestId: 1 } },
  ])('should answer 202 without a body to the notification $method', async (notification) => {
    await start();

    const response = await post({ jsonrpc: '2.0', ...notification }, { authorization: 'Bearer user-1' });

    expect([response.status, await response.text()]).toStrictEqual([202, '']);
  });

  it.each(['GET', 'DELETE', 'PUT', 'PATCH'])('should answer 405 to %s', async (method) => {
    await start();

    const response = await fetch(`${url}/mcp`, { method, headers: { accept: 'text/event-stream' } });

    expect([response.status, response.headers.get('allow')]).toStrictEqual([405, 'POST']);
  });

  it('should give overlapping calls their own user, tenant and correlation id, and take no user from a header', async () => {
    @Module({ imports: [ContextModule, appModule()] })
    class FullModule {}
    await start(FullModule);

    const answers = await Promise.all(
      ['user-1.acme', 'user-2.other', 'user-3'].map(async (token, index) => {
        const response = await post(call('who-am-i'), {
          authorization: `Bearer ${token}`,
          'x-correlation-id': `call-${index}`,
          'x-user-id': 'admin',
          'x-tenant-id': 'admin',
        });
        const { result } = (await response.json()) as { result: { content: unknown } };
        return JSON.parse(text(result.content)) as unknown;
      }),
    );

    expect(answers).toStrictEqual([
      { userId: 'user-1', tenantId: 'acme', correlationId: 'call-0' },
      { userId: 'user-2', tenantId: 'other', correlationId: 'call-1' },
      { userId: 'user-3', tenantId: null, correlationId: 'call-2' },
    ]);
    expect(usersSeenByTool.sort()).toStrictEqual(['user-1', 'user-2', 'user-3']);
  });

  it('should take the correlation id of the request without ContextModule too', async () => {
    await start();

    const response = await post(call('who-am-i'), { authorization: 'Bearer user-1', 'x-correlation-id': 'call-1' });

    expect(await response.text()).toContain('call-1');
  });

  it.each([
    ['no token', {}, 'Bearer'],
    ['another scheme', { authorization: 'Basic dXNlcg==' }, 'Bearer error="invalid_token"'],
    ['an empty token', { authorization: 'Bearer ' }, 'Bearer error="invalid_token"'],
    ['a rejected token', { authorization: 'Bearer expired' }, 'Bearer error="invalid_token"'],
  ])('should answer 401 to %s and run nothing', async (_case, headers, challenge) => {
    await start();

    const response = await post(placeOrder, headers);

    expect([response.status, response.headers.get('www-authenticate')]).toStrictEqual([401, challenge]);
    expect(placed).toStrictEqual([]);
  });

  it('should answer 500 without the cause when the authenticator is down, and run nothing', async () => {
    await start();

    const response = await post(placeOrder, { authorization: 'Bearer down' });

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('s3cret');
    expect(placed).toStrictEqual([]);
  });

  it('should answer a rejected request with Problem Details next to HttpErrorsModule', async () => {
    await start(appModule({ imports: [IdentityModule, HttpErrorsModule.forRoot()] }));

    const response = await post(placeOrder);

    expect([response.status, response.headers.get('www-authenticate')]).toStrictEqual([401, 'Bearer']);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
    expect(await response.json()).toMatchObject({ status: 401, code: 'UNAUTHORIZED', instance: '/mcp' });
  });

  it.each([{}, { allowAnonymous: false }])('should not start without an authenticator and %o', async (options) => {
    await expect(start(appModule({ options, imports: [] }))).rejects.toThrow(
      'McpModule: provide an IAuthenticator under AUTHENTICATOR, or set allowAnonymous to serve the tools to anyone.',
    );
  });

  it('should serve as anonymous with allowAnonymous, whatever the client says', async () => {
    await start(appModule({ options: { allowAnonymous: true }, imports: [] }));

    for (const headers of [{}, { authorization: 'Bearer user-1' }, { 'x-user-id': 'admin', 'x-tenant-id': 'admin' }]) {
      const response = await post(call('who-am-i'), headers);
      expect(await response.text()).toContain(String.raw`{\"userId\":null,\"tenantId\":null,`);
    }
  });

  it('should still authenticate a client that sends a token with allowAnonymous', async () => {
    await start(appModule({ options: { allowAnonymous: true } }));

    expect(await (await post(call('who-am-i'))).text()).toContain(String.raw`\"userId\":null`);
    expect(await (await post(call('who-am-i'), { authorization: 'Bearer user-1' })).text()).toContain(String.raw`\"userId\":\"user-1\"`);
    expect((await post(placeOrder, { authorization: 'Bearer expired' })).status).toBe(401);
    expect((await post(placeOrder, { authorization: 'Basic dXNlcg==' })).status).toBe(401);
    expect(placed).toStrictEqual([]);
  });

  it('should run a request without a token as the principal of a global guard, and one with a token as its own', async () => {
    const canActivate = () => {
      setPrincipal({ userId: 'web', tenantId: 'acme' });
      return true;
    };
    await start(
      appModule({
        options: { allowAnonymous: true },
        imports: [ContextModule, IdentityModule],
        providers: [{ provide: APP_GUARD, useValue: { canActivate } }],
      }),
    );

    expect(await (await post(call('who-am-i'))).text()).toContain(String.raw`{\"userId\":\"web\",\"tenantId\":\"acme\",`);
    expect(await (await post(call('who-am-i'), { authorization: 'Bearer user-1' })).text()).toContain(
      String.raw`{\"userId\":\"user-1\",\"tenantId\":null,`,
    );
  });

  it('should reject a browser from an origin that is not allowed, and run nothing', async () => {
    await start(appModule({ options: { allowAnonymous: true, allowedOrigins: ['https://app.example'] } }));

    expect((await post(placeOrder, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(placeOrder, { origin: 'null' })).status).toBe(403);
    expect(placed).toStrictEqual([]);
    expect((await post(placeOrder, { origin: 'https://app.example' })).status).toBe(200);
  });

  it('should reject every origin by default', async () => {
    await start(appModule({ options: { allowAnonymous: true } }));

    expect((await post(placeOrder, { origin: 'https://app.example' })).status).toBe(403);
    expect(placed).toStrictEqual([]);
  });

  it('should show a failure below 500 with the status declared in HttpErrorsModule, without logging it', async () => {
    await start(appModule({ imports: [IdentityModule, HttpErrorsModule.forRoot(), HttpErrorsModule.forFeature({ OUT_OF_STOCK: 409 })] }));
    const client = await connect('user-1');

    const result = await client.callTool({ name: 'place-order', arguments: { sku: 'none' } });

    expect(result['isError']).toBe(true);
    expect(JSON.parse(text(result['content']))).toStrictEqual({ code: 'OUT_OF_STOCK', status: 409, message: 'No pots left' });
    expect(logged).toStrictEqual([]);
    await client.close();
  });

  it('should hide an unexpected failure from the client and log it', async () => {
    @Module({ imports: [ContextModule, appModule()] })
    class FullModule {}
    await start(FullModule);

    const response = await post(call('place-order', { sku: 'broken' }), { authorization: 'Bearer user-1', 'x-correlation-id': 'call-1' });
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(body).toContain('INTERNAL_ERROR');
    expect(body).not.toContain('s3cret');
    expect(logged).toStrictEqual([
      { level: 'error', message: 'MCP tool failed', fields: { tool: 'place-order', error: new Error('s3cret host'), correlationId: 'call-1' } },
    ]);
  });

  it('should log to the console without a logger of the application', async () => {
    @Module({})
    class NoLogger {}
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await start(appModule({ logger: NoLogger }));

    await post(call('place-order', { sku: 'broken' }), { authorization: 'Bearer user-1' });

    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]?.[0])).toContain('MCP tool failed');
    error.mockRestore();
  });

  it.each([
    ['one message', [placeOrder]],
    ['many messages', [placeOrder, { ...placeOrder, id: 2 }]],
  ])('should answer 400 with Problem Details to a batch of %s, and run nothing', async (_case, batch) => {
    await start(appModule({ imports: [IdentityModule, HttpErrorsModule.forRoot()] }));

    const response = await post(batch, { authorization: 'Bearer user-1' });

    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
    expect(await response.json()).toMatchObject({
      status: 400,
      code: 'BAD_REQUEST',
      detail: 'JSON-RPC batches are not supported: send one message per request',
      instance: '/mcp',
    });
    expect(placed).toStrictEqual([]);
  });

  it('should answer 401 to a batch without a token', async () => {
    await start();

    expect((await post([placeOrder])).status).toBe(401);
    expect(placed).toStrictEqual([]);
  });

  it.each([null, undefined, {}])('should answer 401 and run nothing when the authenticator resolves to %o', async (principal) => {
    const broken = { provide: AUTHENTICATOR, useValue: { authenticate: () => Promise.resolve(principal) } };
    await start(appModule({ imports: [], providers: [broken] }));

    expect((await post(placeOrder, { authorization: 'Bearer user-1' })).status).toBe(401);
    expect(placed).toStrictEqual([]);
  });

  it('should answer a protocol error to an unknown tool and to malformed messages', async () => {
    await start();
    const authorization = 'Bearer user-1';

    expect(await (await post(call('nothing'), { authorization })).json()).toMatchObject({ error: { code: -32602 } });
    expect((await post({ hello: 'world' }, { authorization })).status).toBe(400);
    expect((await post('{', { authorization })).status).toBe(400);
  });

  it.each(['/tools/mcp', 'tools/mcp'])('should serve the configured path %s instead of the default one', async (path) => {
    await start(appModule({ options: { path } }));

    expect((await post(placeOrder, { authorization: 'Bearer user-1' }, '/tools/mcp')).status).toBe(200);
    expect((await post(placeOrder, { authorization: 'Bearer user-1' })).status).toBe(404);
  });

  it('should follow the global prefix, versioning and guards of the application, as any controller', async () => {
    const rejected = { provide: APP_GUARD, useValue: { canActivate: () => false } };
    await start(appModule({ providers: [rejected] }), (application) => {
      application.setGlobalPrefix('api');
      application.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    });

    expect((await post(placeOrder, { authorization: 'Bearer user-1' }, '/api/v1/mcp')).status).toBe(403);
    expect((await post(placeOrder, { authorization: 'Bearer user-1' })).status).toBe(404);
    expect(placed).toStrictEqual([]);
  });

  @RequirePermissions('orders.read')
  @McpTool()
  class RefundTool implements IMcpTool<string> {
    readonly name = 'refund';
    readonly description = 'Refunds an order';
    @RequirePermissions('orders.refund')
    createMessage(): PlaceOrder {
      usersSeenByTool.push(currentExecutionContext()?.userId);
      return new PlaceOrder('refund');
    }
  }

  // Of user-1 in acme, both permissions. Of user-2, only the one of the class, and of user-3, only the one of the method.
  const granted = ['user-1/acme/orders.read', 'user-1/acme/orders.refund', 'user-2/acme/orders.read', 'user-3/acme/orders.refund'];
  const authorizer = {
    can: vi.fn<IAuthorizer['can']>((userId, tenantId, permission) =>
      userId === 'user-down' ? Promise.reject(new Error('s3cret policy server')) : Promise.resolve(granted.includes(`${userId}/${tenantId}/${permission}`)),
    ),
  };
  const withPermissions = [RefundTool, { provide: AUTHORIZER, useValue: authorizer }];
  const failure = async (response: Response) => {
    const { result } = (await response.json()) as { result: { isError?: boolean; content: unknown } };
    return { isError: result.isError, ...(JSON.parse(text(result.content)) as object) };
  };
  const forbidden = { isError: true, code: 'FORBIDDEN', status: 403, message: 'You do not have permission to do this' };

  it('should run a tool for a user with every permission of its class and its createMessage', async () => {
    await start(appModule({ providers: withPermissions }));

    expect(await (await post(call('refund'), { authorization: 'Bearer user-1.acme' })).text()).toContain('order-refund');
    expect(placed).toStrictEqual(['refund']);
  });

  it.each(['user-2.acme', 'user-3.acme', 'user-1.other', 'user-1'])('should answer 403 to %s, without every permission, and run nothing', async (token) => {
    await start(appModule({ providers: withPermissions }));

    const response = await post(call('refund'), { authorization: `Bearer ${token}` });

    expect(response.status).toBe(200);
    expect(await failure(response)).toStrictEqual(forbidden);
    expect([placed, usersSeenByTool, logged]).toStrictEqual([[], [], []]);
  });

  it('should list every tool, and run one that asks for no permission, whatever the user holds', async () => {
    await start(appModule({ providers: withPermissions }));
    const client = await connect('user-9');

    expect((await client.listTools()).tools.map(({ name }) => name).sort()).toStrictEqual(['place-order', 'refund', 'who-am-i']);
    expect(await (await post(placeOrder, { authorization: 'Bearer user-9' })).text()).toContain('order-pot');
    expect(authorizer.can).not.toHaveBeenCalled();
    await client.close();
  });

  it('should refuse an anonymous call to a tool that asks for permissions, without asking the authorizer', async () => {
    await start(appModule({ options: { allowAnonymous: true }, providers: withPermissions }));

    expect(await failure(await post(call('refund'), { 'x-user-id': 'user-1', 'x-tenant-id': 'acme' }))).toStrictEqual({
      isError: true,
      code: 'UNAUTHENTICATED',
      status: 401,
      message: 'A valid token is required',
    });
    expect([placed, usersSeenByTool]).toStrictEqual([[], []]);
    expect(authorizer.can).not.toHaveBeenCalled();
    expect(await (await post(placeOrder)).text()).toContain('order-pot');
  });

  it('should check the permissions of the user that a global guard set', async () => {
    const canActivate = () => {
      setPrincipal({ userId: 'user-2', tenantId: 'acme' });
      return true;
    };
    await start(
      appModule({
        options: { allowAnonymous: true },
        imports: [ContextModule, IdentityModule],
        providers: [...withPermissions, { provide: APP_GUARD, useValue: { canActivate } }],
      }),
    );

    expect(await failure(await post(call('refund')))).toStrictEqual(forbidden);
    expect(await (await post(call('refund'), { authorization: 'Bearer user-1.acme' })).text()).toContain('order-refund');
    expect(placed).toStrictEqual(['refund']);
  });

  it('should run nothing when the authorizer fails, and log it without telling the client', async () => {
    await start(appModule({ providers: withPermissions }));

    const body = await (await post(call('refund'), { authorization: 'Bearer user-down' })).text();

    expect(body).toContain('INTERNAL_ERROR');
    expect(body).not.toContain('s3cret');
    expect(placed).toStrictEqual([]);
    expect(logged).toMatchObject([{ message: 'MCP tool failed', fields: { tool: 'refund', error: new Error('s3cret policy server') } }]);
  });

  it('should not start when a tool asks for permissions and there is no authorizer', async () => {
    await expect(start(appModule({ providers: [RefundTool] }))).rejects.toThrow(
      'McpModule: RefundTool has @RequirePermissions. Provide an IAuthorizer under AUTHORIZER.',
    );
  });

  @McpTool()
  class SameName extends PlaceOrderTool {}

  @McpTool()
  @Injectable({ scope: Scope.REQUEST })
  class RequestScoped extends PlaceOrderTool {}

  it.each([
    ['a repeated name', [SameName], 'a tool named "place-order" is already registered'],
    ['a request-scoped tool', [RequestScoped], 'RequestScoped cannot be an MCP tool: it is request-scoped, directly or through a dependency. MCP tools must be singletons.'],
  ])('should not start with %s', async (_case, providers, message) => {
    await expect(start(appModule({ providers }))).rejects.toThrow(message);
  });

  it('should not start with a request-scoped authenticator', async () => {
    const scoped = { provide: AUTHENTICATOR, scope: Scope.REQUEST, useFactory: () => authenticator };

    await expect(start(appModule({ imports: [], providers: [scoped] }))).rejects.toThrow('AUTHENTICATOR');
  });
});

it('should reject at compile time a class that is not a tool', () => {
  // @ts-expect-error: no createMessage()
  @McpTool()
  class NoMessage {
    readonly name = 'nothing';
    readonly description = 'Nothing';
  }

  expect(NoMessage).toBeDefined();
});

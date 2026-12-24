import 'reflect-metadata';

import { Query, runWithMessage, type IQueryBus, type IQueryHandler } from '@jsisques/ddd-kit/application';
import { UnauthenticatedException, type IAuthenticator, type IAuthorizer } from '@jsisques/ddd-kit/transport';
import { Inject, Module, type INestApplication } from '@nestjs/common';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host.js';
import { NestFactory } from '@nestjs/core';
import { Field, Mutation, ObjectType, Query as GraphqlQuery, ResolveField, Resolver } from '@nestjs/graphql';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ContextModule } from '../context/index.js';
import { RequestMessage } from '../context/request-message.js';
import { CqrsModule, QUERY_BUS, QueryHandler } from '../cqrs/index.js';
import { GraphqlModule, type IGraphqlOptions } from '../graphql/index.js';
import { AuthGuard } from './auth.guard.js';
import { AuthModule, AUTHORIZER, CurrentPrincipal, currentPrincipal, Public, RequirePermissions, type ICurrentPrincipal } from './index.js';

const ran: string[] = [];
const seenTokens: string[] = [];

// Takes tokens as `<prefix>-<user>`.
const authenticatorOf = (prefix: string): IAuthenticator => ({
  authenticate: async (token) => {
    seenTokens.push(token);
    await new Promise((resolve) => setImmediate(resolve));
    if (token === 'down') throw new Error('s3cret key server');
    if (!token.startsWith(`${prefix}-`)) throw new UnauthenticatedException();
    return { userId: token.slice(prefix.length + 1), tenantId: 'acme' };
  },
});

const authorizer: IAuthorizer = { can: async (userId, _tenantId, permission) => userId === 'admin' || permission === 'orders.read' };

class WhoAmI extends Query<unknown> {}

@QueryHandler(WhoAmI)
class WhoAmIHandler implements IQueryHandler<WhoAmI> {
  readonly execute = async () => currentPrincipal();
}

@ObjectType()
class Order {
  @Field(() => String)
  id!: string;
}

@Resolver(() => Order)
class OrdersResolver {
  constructor(@Inject(QUERY_BUS) private readonly queries: IQueryBus) {}

  @GraphqlQuery(() => String, { nullable: true })
  async me(@CurrentPrincipal() principal: ICurrentPrincipal) {
    ran.push('me');
    return JSON.stringify({ resolver: principal, handler: await this.queries.ask(new WhoAmI()) });
  }

  @RequirePermissions('orders.write')
  @Mutation(() => String, { nullable: true })
  purge() {
    ran.push('purge');
    return 'purged';
  }

  @Public()
  @GraphqlQuery(() => String)
  open() {
    return 'open';
  }

  @Public()
  @GraphqlQuery(() => Order)
  order() {
    return { id: '1' };
  }
}

@Resolver(() => Order)
class CostResolver {
  @RequirePermissions('orders.write')
  @ResolveField('cost', () => String, { nullable: true })
  cost() {
    ran.push('cost');
    return '10';
  }
}

const appModule = (options: Partial<IGraphqlOptions> = {}, resolvers = [OrdersResolver]) => {
  @Module({
    imports: [
      ContextModule,
      CqrsModule.forRoot({ observability: false }),
      AuthModule.forRoot({ credentials: { session: { authenticator: 'SESSIONS', cookie: 'sid' }, api: { authenticator: 'API' } } }),
      GraphqlModule.forRoot({ maxComplexity: 50, autoSchemaFile: true, ...options }),
    ],
    providers: [
      ...resolvers,
      WhoAmIHandler,
      { provide: 'SESSIONS', useValue: authenticatorOf('web') },
      { provide: 'API', useValue: authenticatorOf('api') },
      { provide: AUTHORIZER, useValue: authorizer },
    ],
  })
  class AppModule {}
  return AppModule;
};

const adapters = [
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
] as const;

describe.each(adapters)('AuthModule with GraphQL on %s', (_name, adapter) => {
  let app: INestApplication | undefined;

  const start = async (module: object = appModule()) => {
    app = await NestFactory.create(module as never, adapter(), { logger: false, abortOnError: false });
    await app.listen(0, '127.0.0.1');
  };

  const ask = async (query: string, headers: Record<string, string> = {}) => {
    const response = await fetch(`${await app?.getUrl()}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ query }),
    });
    const { data, errors } = (await response.json()) as {
      data: Record<string, string | null>;
      errors?: { path: string[]; message: string; extensions: unknown }[];
    };
    const problems = errors?.map(({ path, extensions }) => [path.join('.'), extensions]);
    return { status: response.status, challenge: response.headers.get('www-authenticate'), data, problems, text: JSON.stringify(errors) };
  };

  const unauthorized = { code: 'UNAUTHORIZED', status: 401 };
  const forbidden = { code: 'FORBIDDEN', status: 403 };

  beforeEach(() => {
    ran.length = 0;
    seenTokens.length = 0;
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it.each([
    ['the session', { cookie: 'sid=web-ana' }, 'session'],
    ['the token', { authorization: 'Bearer api-ana' }, 'api'],
  ])('should tell the resolver, and the handlers it calls, the user and credential of %s', async (_case, headers, credential) => {
    await start();
    const principal = { userId: 'ana', tenantId: 'acme', credential };

    const { data } = await ask('{ me }', headers as Record<string, string>);
    expect(JSON.parse(data['me'] ?? '')).toStrictEqual({ resolver: principal, handler: principal });
  });

  it.each([
    ['no credential', {}],
    ['a rejected token', { authorization: 'Bearer expired' }],
    ['a rejected session next to a valid token', { cookie: 'sid=expired', authorization: 'Bearer api-ana' }],
  ])('should fail only the fields that are not public with %s, and not run them', async (_case, headers) => {
    await start();

    expect(await ask('{ open a: me b: me }', headers as Record<string, string>)).toMatchObject({
      status: 200,
      challenge: null,
      data: { open: 'open', a: null, b: null },
      problems: [
        ['a', unauthorized],
        ['b', unauthorized],
      ],
    });
    expect(ran).toStrictEqual([]);
  });

  it('should authenticate the credential once for all the fields of a request, and again for the next one', async () => {
    await start();

    const { data } = await ask('{ a: me b: me c: me }', { cookie: 'sid=web-ana' });
    expect(Object.values(data).map((me) => (JSON.parse(me ?? '') as { resolver: unknown }).resolver)).toStrictEqual(
      Array.from({ length: 3 }, () => ({ userId: 'ana', tenantId: 'acme', credential: 'session' })),
    );
    expect(seenTokens).toStrictEqual(['web-ana']);

    await ask('{ me }', { cookie: 'sid=web-ana' });
    expect(seenTokens).toStrictEqual(['web-ana', 'web-ana']);
  });

  it('should keep the principals of overlapping requests apart', async () => {
    await start();
    const users = ['ana', 'bea', 'eva'];

    const answers = await Promise.all(users.map((user) => ask('{ me }', { cookie: `sid=web-${user}` })));
    expect(answers.map(({ data }) => (JSON.parse(data['me'] ?? '') as { handler: ICurrentPrincipal }).handler.userId)).toStrictEqual(users);
  });

  it('should run a resolver only for a user with its permissions', async () => {
    await start();

    expect(await ask('mutation { purge }', { cookie: 'sid=web-ana' })).toMatchObject({
      status: 200,
      challenge: null,
      data: { purge: null },
      problems: [['purge', forbidden]],
    });
    expect(ran).toStrictEqual([]);
    expect((await ask('mutation { purge }', { cookie: 'sid=web-admin' })).data).toStrictEqual({ purge: 'purged' });
  });

  it('should hide why the authenticator failed, and not run the resolver', async () => {
    await start();

    const { problems, text } = await ask('{ me }', { cookie: 'sid=down' });
    expect(problems).toStrictEqual([['me', { code: 'INTERNAL_ERROR', status: 500 }]]);
    expect(text).not.toContain('s3cret');
    expect(ran).toStrictEqual([]);
  });

  it('should authenticate with a context of the application', async () => {
    await start(appModule({ context: () => ({ loaders: {} }) }));

    expect((await ask('{ me }', { cookie: 'sid=web-ana' })).problems).toBeUndefined();
    expect((await ask('{ me }')).problems).toStrictEqual([['me', unauthorized]]);
  });

  it('should read the credential of each request when the context of the application keeps the first one', async () => {
    let first: unknown;
    const context = (request: { req?: unknown }) => ({ req: (first ??= request.req ?? request) });
    await start(appModule({ context }));

    expect((await ask('{ me }', { cookie: 'sid=web-ana' })).problems).toBeUndefined();
    ran.length = 0;
    expect((await ask('{ me }')).problems).toStrictEqual([['me', unauthorized]]);
    expect(ran).toStrictEqual([]);
  });

  it('should check the permissions of a field when the guards of the fields are on', async () => {
    await start(appModule({ fieldResolverEnhancers: ['guards'] }, [OrdersResolver, CostResolver] as never));

    expect(await ask('{ order { id cost } }')).toMatchObject({ data: { order: { id: '1', cost: null } }, problems: [['order.cost', unauthorized]] });
    expect((await ask('{ order { cost } }', { cookie: 'sid=web-ana' })).problems).toStrictEqual([['order.cost', forbidden]]);
    expect(ran).toStrictEqual([]);
    expect((await ask('{ order { cost } }', { cookie: 'sid=web-admin' })).data).toStrictEqual({ order: { cost: '10' } });
  });

  it('should reject what is neither a route nor a resolver, also inside a request with a valid credential', async () => {
    await start();
    const context = new ExecutionContextHost([], OrdersResolver, OrdersResolver.prototype.me);
    context.setType('ws');

    const request = new RequestMessage({ correlationId: 'c', causationId: null, userId: null, tenantId: null }, { cookie: 'sid=web-ana' });

    await expect(runWithMessage(request, async () => app?.get(AuthGuard, { strict: false }).canActivate(context))).rejects.toThrow(
      'AuthModule: only HTTP routes and GraphQL resolvers can be authenticated.',
    );
    expect(seenTokens).toStrictEqual([]);
  });
});

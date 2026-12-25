import 'reflect-metadata';

// Criteria as a value: `import type` would leave it out of the metadata that the pipes read.
import { Criteria, FilterFieldRegistry } from '@jsisques/ddd-kit/domain';
import { Global, Module, type ArgumentMetadata, type INestApplication, type Provider } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Args, Field, Int, InterfaceType, ObjectType, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { ExpressAdapter } from '@nestjs/platform-express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RequirePermissions } from '../auth/index.js';
import { CriteriaArg, GraphqlModule, LOGGER, type IGraphqlOptions } from './index.js';

@InterfaceType()
abstract class HasLines {
  @Field(() => [String])
  lines!: string[];
}

@ObjectType({ implements: () => [HasLines] })
class Cart extends HasLines {
  @Field(() => String)
  id!: string;
}

@ObjectType()
class Item {
  @Field(() => String)
  name!: string;
}

@InterfaceType()
abstract class HasItems {
  @Field(() => [Item])
  items!: Item[];
}

@ObjectType({ implements: () => [HasItems] })
class Shop extends HasItems {
  @Field(() => String)
  id!: string;
}

const ran: string[] = [];
const logged: string[] = [];

@Resolver(() => Cart)
class CartResolver {
  @Query(() => [Cart], { complexity: ({ args, childComplexity }) => childComplexity * (args as { size: number }).size })
  carts(@Args('size', { type: () => Int }) size: number) {
    ran.push(`carts ${size}`);
    return [{ id: '1' }];
  }

  @Query(() => Cart)
  cart() {
    return { id: '1' };
  }

  @ResolveField('lines', () => [String], { complexity: 100 })
  lines() {
    ran.push('lines');
    return ['pot'];
  }

  @Query(() => String, { nullable: true })
  unreadable() {
    return { host: 's3cret' };
  }

  @Query(() => Int)
  found(@CriteriaArg({ fields: new FilterFieldRegistry({ status: ['eq'] }), defaultPageSize: 10, maxPageSize: 50 }) criteria: Criteria) {
    return criteria.filters.length;
  }
}

@Resolver(() => Shop)
class ShopResolver {
  @Query(() => Shop)
  shop() {
    return { id: '1' };
  }

  @ResolveField('items', () => [Item], { complexity: ({ args, childComplexity }) => childComplexity * (args as { size: number }).size })
  items(@Args('size', { type: () => Int, defaultValue: 50 }) size: number) {
    ran.push(`items ${size}`);
    return [{ name: 'pot' }];
  }
}

@Resolver(() => Cart)
class OwnerResolver {
  @RequirePermissions('carts.audit')
  @ResolveField('owner', () => String)
  owner() {
    return 'ana';
  }
}

@RequirePermissions('carts.read')
@Resolver(() => Cart)
class TotalResolver {
  @ResolveField('total', () => Int)
  total() {
    return 1;
  }
}

@Global()
@Module({ providers: [{ provide: LOGGER, useValue: { log: (_: string, message: string) => void logged.push(message) } }], exports: [LOGGER] })
class LoggerModule {}

describe('GraphqlModule guards', () => {
  let app: INestApplication | undefined;
  let nodeEnv: string | undefined;

  const start = async (options: Partial<IGraphqlOptions> = {}, resolvers: Provider[] = []) => {
    @Module({ imports: [LoggerModule, GraphqlModule.forRoot({ autoSchemaFile: true, maxComplexity: 20, ...options })], providers: [CartResolver, ShopResolver, ...resolvers] })
    class AppModule {}
    app = await NestFactory.create(AppModule, new ExpressAdapter(), { logger: false, abortOnError: false });
    return app;
  };

  const ask = async (query: string, started?: INestApplication) => {
    const server = started ?? (await start());
    await server.listen(0, '127.0.0.1');
    const response = await fetch(`${await server.getUrl()}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    return { status: response.status, text: await response.text() };
  };

  beforeEach(() => {
    nodeEnv = process.env['NODE_ENV'];
    ran.length = 0;
    logged.length = 0;
  });
  afterEach(async () => {
    process.env['NODE_ENV'] = nodeEnv;
    await app?.close();
    app = undefined;
  });

  it('should not let a list that asks only for __typename run for free', async () => {
    const aliases = Array.from({ length: 21 }, (_, index) => `a${index}: carts(size: 50) { __typename }`).join(' ');

    expect((await ask(`{ ${aliases} }`)).status).toBe(400);
    expect(ran).toStrictEqual([]);
  });

  it('should count the complexity of the object when its field is read through an interface', async () => {
    expect((await ask('{ cart { ... on HasLines { lines } } }')).status).toBe(400);
    expect(ran).toStrictEqual([]);
  });

  it('should count the arguments that only the object has when its field is read through an interface', async () => {
    expect((await ask('{ shop { ... on HasItems { items { name } } } }')).status).toBe(400);
    expect(ran).toStrictEqual([]);
  });

  it('should hide and log a value that graphql-js cannot serialize', async () => {
    const { text } = await ask('{ unreadable }');

    expect(JSON.parse(text)).toStrictEqual({
      errors: [
        {
          message: 'An unexpected error occurred.',
          locations: [{ line: 1, column: 3 }],
          path: ['unreadable'],
          extensions: { code: 'INTERNAL_ERROR', status: 500 },
        },
      ],
      data: { unreadable: null },
    });
    expect(logged).toStrictEqual(['GraphQL request failed']);
  });

  it('should send no stacktrace when its option is undefined', async () => {
    process.env['NODE_ENV'] = 'development';
    // A variable of the environment that is not set.
    const options = { includeStacktraceInErrorResponses: undefined } as unknown as Partial<IGraphqlOptions>;

    expect((await ask('{ unreadable }', await start(options))).text).not.toContain('stacktrace');
  });

  it('should hide the class of the criteria from the global pipes, which would validate the input against it', async () => {
    const metatypes: unknown[] = [];
    const server = await start();
    server.useGlobalPipes({
      transform: (value: unknown, { metatype }: ArgumentMetadata) => {
        metatypes.push(metatype);
        return value;
      },
    });

    const { text } = await ask('{ found(criteria: { filters: [{ field: "status", operator: eq, value: "open" }] }) }', server);

    expect(JSON.parse(text)).toStrictEqual({ data: { found: 1 } });
    expect(metatypes).toStrictEqual([Object]);
  });

  it.each(['subscriptions', 'installSubscriptionHandlers', 'formatError', 'autoTransformHttpErrors', 'driver'])(
    'should refuse %s, also from a variable',
    (name) => {
      const options = { autoSchemaFile: true, maxComplexity: 20, [name]: true } as IGraphqlOptions;

      expect(() => GraphqlModule.forRoot(options)).toThrow(`GraphqlModule: ${name} is not accepted`);
    },
  );

  it.each([
    ['the field', OwnerResolver, 'OwnerResolver.owner'],
    ['its class', TotalResolver, 'TotalResolver.total'],
  ])('should not start when nobody would check the permissions that %s declares', async (_case, resolver, name) => {
    await expect((await start({}, [resolver])).init()).rejects.toThrow(
      `GraphqlModule: ${name} is a field with @RequirePermissions, which NestJS ignores. Set fieldResolverEnhancers: ['guards'].`,
    );

    const checked = await start({ fieldResolverEnhancers: ['guards'] }, [resolver]);
    await expect(checked.init()).resolves.toBeDefined();
  });
});

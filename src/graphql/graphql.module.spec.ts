import 'reflect-metadata';

import type { ILogger } from '@jsisques/ddd-kit/application';
import { Criteria, DomainException, FilterFieldRegistry } from '@jsisques/ddd-kit/domain';
import {
  BadRequestException,
  Global,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Module,
  NotFoundException,
  UseGuards,
  type BeforeApplicationShutdown,
  type CanActivate,
  type INestApplication,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Args, Field, Int, ObjectType, Query, Resolver } from '@nestjs/graphql';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { getIntrospectionQuery, GraphQLError, GraphQLScalarType } from 'graphql';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContextModule } from '../context/index.js';
import { HttpErrorsModule } from '../http/index.js';
import { CriteriaArg, GraphqlModule, LOGGER, type IGraphqlOptions } from './index.js';

@ObjectType()
class Order {
  @Field(() => String)
  id!: string;

  @Field(() => String)
  name!: string;
}

class OutOfStock extends DomainException {
  constructor() {
    super('OUT_OF_STOCK', 'No pots left');
  }
}

const options = {
  fields: new FilterFieldRegistry({ status: ['eq', 'in'], total: ['gt'], createdAt: ['gte'], deletedAt: ['eq'] }),
  fieldTypes: { total: 'number', createdAt: 'date' },
  defaultPageSize: 10,
  maxPageSize: 50,
} as const;

const typedOptions = {
  fields: new FilterFieldRegistry({ status: { type: 'string', operators: ['eq', 'in'] }, total: 'number', paid: 'boolean', createdAt: 'date' }),
  defaultPageSize: 10,
  maxPageSize: 50,
};

// A scalar of the application that rejects what it gets with a plain Error.
const Sku = new GraphQLScalarType({
  name: 'Sku',
  parseValue: () => {
    throw new Error('s3cret pattern');
  },
});

const ran: string[] = [];
const seen: Criteria[] = [];
let gate: Promise<void> | undefined;
const orders = [{ id: '1', name: 'pot' }];

@Injectable()
class Deny implements CanActivate {
  canActivate(): boolean {
    return false;
  }
}

const failures: Record<string, () => Error> = {
  domain: () => new OutOfStock(),
  unknown: () => new Error('s3cret host'),
  notFound: () => new NotFoundException('No such order'),
  several: () => new BadRequestException(['name is required', 'total is too low']),
  internal: () => new InternalServerErrorException(['s3cret host']),
  outOfRange: () => new HttpException('s3cret host', 302),
  onPurpose: () => new GraphQLError('Nothing to see', { extensions: { code: 'NOTHING' } }),
};

@Resolver(() => Order)
class OrdersResolver {
  @Query(() => [Order])
  orders(@CriteriaArg(options) criteria: Criteria): Order[] {
    ran.push('orders');
    seen.push(criteria);
    return orders;
  }

  @Query(() => [Order])
  typedOrders(@CriteriaArg(typedOptions) criteria: Criteria): Order[] {
    ran.push('typedOrders');
    seen.push(criteria);
    return orders;
  }

  // The example of the README: a list that costs as many times as its page is long.
  @Query(() => [Order], {
    complexity: ({ args, childComplexity }) => childComplexity * (args.criteria?.pagination?.pageSize ?? 10),
  })
  pagedOrders(@CriteriaArg(options) criteria: Criteria): Order[] {
    ran.push('pagedOrders');
    seen.push(criteria);
    return orders;
  }

  @Query(() => Boolean)
  bySku(@Args('sku', { type: () => Sku }) sku: string): boolean {
    ran.push(`bySku ${sku}`);
    return true;
  }

  @Query(() => Boolean, { nullable: true })
  fail(@Args('kind', { type: () => String }) kind: string): boolean {
    ran.push('fail');
    throw failures[kind]?.() ?? new Error('unknown kind');
  }

  @UseGuards(Deny)
  @Query(() => Boolean, { nullable: true })
  guarded(): boolean {
    ran.push('guarded');
    return true;
  }

  @Query(() => Boolean)
  async slow(): Promise<boolean> {
    ran.push('slow');
    await gate;
    return true;
  }

  @Query(() => Boolean, { complexity: 10 })
  costly(): boolean {
    ran.push('costly');
    return true;
  }

  @Query(() => Boolean, { complexity: ({ args }) => (args as { count: number }).count })
  sized(@Args('count', { type: () => Int }) count: number): boolean {
    ran.push(`sized ${count}`);
    return true;
  }
}

@Module({ providers: [OrdersResolver, Deny] })
class OrdersModule {}

const logged: { level: string; message: string; fields: Record<string, unknown> }[] = [];
const fakeLogger: ILogger = { log: (level, message, fields = {}) => void logged.push({ level, message, fields }) };

@Global()
@Module({ providers: [{ provide: LOGGER, useValue: fakeLogger }], exports: [LOGGER] })
class LoggerModule {}

const appModule = (graphql: Partial<IGraphqlOptions> = {}, imports: NonNullable<Parameters<typeof Module>[0]['imports']> = []) => {
  @Module({
    imports: [LoggerModule, OrdersModule, ...imports, GraphqlModule.forRoot({ autoSchemaFile: true, maxComplexity: 1000, ...graphql })],
  })
  class AppModule {}
  return AppModule;
};

const adapters = [
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
] as const;

interface IAnswer {
  status: number;
  headers: Headers;
  body: { data?: unknown; errors?: { message: string; path?: unknown; locations?: unknown; extensions: Record<string, unknown> }[] };
}

describe.each(adapters)('GraphqlModule on %s', (_name, adapter) => {
  let app: INestApplication | undefined;
  let url: string;

  const start = async (module: object = appModule()) => {
    app = await NestFactory.create(module as never, adapter(), { logger: false, abortOnError: false });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  };

  const post = async (body: Record<string, unknown>, headers: Record<string, string> = {}, path = '/graphql'): Promise<IAnswer> => {
    const response = await fetch(`${url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(2000),
    });
    return { status: response.status, headers: response.headers, body: (await response.json()) as IAnswer['body'] };
  };

  const ask = (query: string, variables?: Record<string, unknown>) => post({ query, variables });

  // The message and extensions of each error: what a client acts on.
  const errorsOf = ({ body }: IAnswer) => body.errors?.map(({ message, extensions }) => ({ message, extensions }));

  beforeEach(() => {
    ran.length = 0;
    seen.length = 0;
    logged.length = 0;
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  const everyArgument = {
    filters: [
      { field: 'status', operator: 'in', value: ['open', 'paid'] },
      { field: 'total', operator: 'gt', value: 5 },
      { field: 'deletedAt', operator: 'eq', value: null },
    ],
    sorts: [{ field: 'total', direction: 'desc' }],
    pagination: { page: 2, pageSize: 20 },
  };
  const expected = new Criteria({
    filters: everyArgument.filters as never,
    sorts: everyArgument.sorts as never,
    pagination: everyArgument.pagination,
  });

  it('should hand the resolver a Criteria with the filters, sorts and page written in the query', async () => {
    await start();

    const answer = await ask(`{ orders(criteria: {
      filters: [{ field: "status", operator: in, value: ["open", "paid"] }, { field: "total", operator: gt, value: 5 }, { field: "deletedAt", operator: eq, value: null }]
      sorts: [{ field: "total", direction: desc }]
      pagination: { page: 2, pageSize: 20 }
    }) { id } }`);

    expect(answer.body).toStrictEqual({ data: { orders: [{ id: '1' }] } });
    expect(seen).toStrictEqual([expected]);
    expect(seen[0]).toBeInstanceOf(Criteria);
  });

  it('should hand the resolver a Criteria with the arguments sent as variables', async () => {
    await start();

    const whole = await ask('query($criteria: CriteriaInput) { orders(criteria: $criteria) { id } }', { criteria: everyArgument });
    const inside = await ask(
      'query($list: FilterValue, $none: FilterValue) { orders(criteria: { filters: [{ field: "status", operator: in, value: $list }, { field: "deletedAt", operator: eq, value: $none }] }) { id } }',
      { list: ['open'], none: null },
    );

    expect([whole.status, inside.status]).toStrictEqual([200, 200]);
    expect(seen[0]).toStrictEqual(expected);
    expect(seen[1]?.filters).toStrictEqual([
      { field: 'status', operator: 'in', value: ['open'] },
      { field: 'deletedAt', operator: 'eq', value: null },
    ]);
  });

  it.each(['orders', 'orders(criteria: null)', 'orders(criteria: {})'])('should paginate with defaultPageSize for %s', async (field) => {
    await start();

    await ask(`{ ${field} { id } }`);

    expect(seen).toStrictEqual([new Criteria({ pagination: { page: 1, pageSize: 10 } })]);
  });

  it('should convert the text of a date field of fieldTypes', async () => {
    await start();

    await ask('{ orders(criteria: { filters: [{ field: "createdAt", operator: gte, value: "2026-01-02" }] }) { id } }');

    expect(seen[0]?.filters).toStrictEqual([{ field: 'createdAt', operator: 'gte', value: new Date('2026-01-02') }]);
  });

  it('should convert the text of the fields declared by their type', async () => {
    await start();

    await ask(`{ typedOrders(criteria: { filters: [
      { field: "total", operator: gt, value: "5" }
      { field: "paid", operator: eq, value: "true" }
      { field: "createdAt", operator: gte, value: "2026-01-02" }
    ] }) { id } }`);

    expect(seen[0]?.filters).toStrictEqual([
      { field: 'total', operator: 'gt', value: 5 },
      { field: 'paid', operator: 'eq', value: true },
      { field: 'createdAt', operator: 'gte', value: new Date('2026-01-02') },
    ]);
  });

  it.each([
    ['createdAt', 'gte', 'yesterday', 'NOT_A_DATE'],
    ['total', 'gt', 'many', 'NOT_A_NUMBER'],
    ['paid', 'eq', 'maybe', 'NOT_A_BOOLEAN'],
    ['status', 'contains', 'open', 'OPERATOR_NOT_ALLOWED'],
  ])('should reject the filter %s %s "%s" of a typed field with %s, and run nothing', async (field, operator, value, code) => {
    await start();

    const answer = await ask(`{ typedOrders(criteria: { filters: [{ field: "${field}", operator: ${operator}, value: "${value}" }] }) { id } }`);

    expect(answer.body.errors).toMatchObject([{ extensions: { code: 'INVALID_REQUEST', status: 400, errors: [{ code }] } }]);
    expect(ran).toStrictEqual([]);
  });

  it.each([
    [
      'a pageSize above the maximum',
      '{ pagination: { pageSize: 51 } }',
      'INVALID_REQUEST',
      'The request is not valid: 1 problem',
      [{ parameter: 'pagination.pageSize', detail: 'must be at most 50', code: 'PAGE_SIZE_ABOVE_LIMIT' }],
    ],
    [
      'an object as value',
      '{ filters: [{ field: "status", operator: eq, value: { not: "open" } }] }',
      'INVALID_REQUEST',
      'The request is not valid: 1 problem',
      [{ parameter: 'filters[0].value', detail: 'must be a string, number, boolean, date or null', code: 'INVALID_VALUE' }],
    ],
    [
      'a filter without a value',
      '{ filters: [{ field: "status", operator: eq }] }',
      'INVALID_REQUEST',
      'The request is not valid: 1 problem',
      [{ parameter: 'filters[0].value', detail: 'required', code: 'VALUE_REQUIRED' }],
    ],
    [
      'a field outside the registry',
      '{ sorts: [{ field: "password", direction: asc }] }',
      'INVALID_REQUEST',
      'The request is not valid: 1 problem',
      [{ parameter: 'sorts[0].field', detail: 'Invalid filter field: unknown field "password"', code: 'UNKNOWN_FIELD' }],
    ],
  ])('should answer %s with its code and status, and run nothing', async (_case, criteria, code, message, errors) => {
    await start();

    const answer = await ask(`{ orders(criteria: ${criteria}) { id } }`);

    expect(errorsOf(answer)).toStrictEqual([{ message, extensions: { code, status: 400, errors } }]);
    expect(answer.body.errors?.[0]?.path).toStrictEqual(['orders']);
    expect(ran).toStrictEqual([]);
    expect(logged).toStrictEqual([]);
  });

  it.each([
    ['with', [HttpErrorsModule.forRoot(), HttpErrorsModule.forFeature({ OUT_OF_STOCK: 409 })], 409],
    ['without', [], 500],
  ])('should answer a domain exception %s HttpErrorsModule with its status', async (_case, imports, status) => {
    await start(appModule({}, imports));

    const answer = await ask('{ fail(kind: "domain") }');

    const message = status < 500 ? 'No pots left' : 'An unexpected error occurred.';
    expect(errorsOf(answer)).toStrictEqual([{ message, extensions: { code: 'OUT_OF_STOCK', status } }]);
    expect(answer.body.data).toStrictEqual({ fail: null });
    expect(logged).toHaveLength(status < 500 ? 0 : 1);
  });

  it('should hide an unknown error, and log it once with its cause and the correlation id', async () => {
    await start(appModule({}, [ContextModule]));

    const answer = await post({ query: '{ fail(kind: "unknown") }' }, { 'x-correlation-id': 'call-1' });

    expect(answer.status).toBe(200);
    expect(answer.body).toStrictEqual({
      errors: [
        {
          message: 'An unexpected error occurred.',
          locations: [{ line: 1, column: 3 }],
          path: ['fail'],
          extensions: { code: 'INTERNAL_ERROR', status: 500 },
        },
      ],
      data: { fail: null },
    });
    expect(logged).toStrictEqual([
      {
        level: 'error',
        message: 'GraphQL request failed',
        fields: { error: new Error('s3cret host'), code: 'INTERNAL_ERROR', status: 500, path: ['fail'], correlationId: 'call-1' },
      },
    ]);
  });

  it('should send the stacktrace only when the application asks for it', async () => {
    await start(appModule({ includeStacktraceInErrorResponses: true }));

    const [error] = (await ask('{ fail(kind: "domain") }')).body.errors ?? [];

    expect(error?.extensions['stacktrace']).toBeInstanceOf(Array);
  });

  it.each([
    ['a guard', 'guarded', 'Forbidden resource', 'FORBIDDEN', 403, undefined],
    ['a NotFoundException', 'fail(kind: "notFound")', 'No such order', 'NOT_FOUND', 404, undefined],
    [
      'an HttpException with several messages',
      'fail(kind: "several")',
      'Bad Request Exception',
      'BAD_REQUEST',
      400,
      [{ detail: 'name is required' }, { detail: 'total is too low' }],
    ],
  ])('should answer %s with the code and status of HTTP, without logging it', async (_case, field, message, code, status, errors) => {
    await start();

    const answer = await ask(`{ ${field} }`);

    expect(answer.status).toBe(200);
    expect(errorsOf(answer)).toStrictEqual([{ message, extensions: { code, status, ...(errors ? { errors } : {}) } }]);
    expect(logged).toStrictEqual([]);
  });

  it.each([
    ['an HttpException from 500 on', 'internal', 'INTERNAL_SERVER_ERROR'],
    ['an HttpException outside 400 to 599', 'outOfRange', 'INTERNAL_ERROR'],
  ])('should hide %s and log it', async (_case, kind, code) => {
    await start();

    const answer = await ask(`{ fail(kind: "${kind}") }`);

    expect(errorsOf(answer)).toStrictEqual([{ message: 'An unexpected error occurred.', extensions: { code, status: 500 } }]);
    expect(logged.map(({ fields }) => fields['code'])).toStrictEqual([code]);
  });

  it('should leave a GraphQLError thrown on purpose as it is', async () => {
    await start();

    const answer = await ask('{ fail(kind: "onPurpose") }');

    expect(errorsOf(answer)).toStrictEqual([{ message: 'Nothing to see', extensions: { code: 'NOTHING' } }]);
    expect(logged).toStrictEqual([]);
  });

  it.each([
    ['a syntax error', '{ orders { id }', 'GRAPHQL_PARSE_FAILED'],
    ['a validation error', '{ orders { password } }', 'GRAPHQL_VALIDATION_FAILED'],
  ])('should keep the code of Apollo for %s', async (_case, query, code) => {
    await start();

    const answer = await ask(query);

    expect(answer.status).toBe(400);
    expect(answer.body.errors?.map(({ extensions }) => extensions)).toStrictEqual([{ code }]);
    expect(logged).toStrictEqual([]);
  });

  it.each([
    ['below', 4],
    ['exactly at', 3],
  ])('should run a query %s the limit', async (_case, maxComplexity) => {
    await start(appModule({ maxComplexity }));

    expect((await ask('{ orders { id name } }')).body).toStrictEqual({ data: { orders } });
  });

  const tooComplex = (complexity: number, maximum: number) => ({
    errors: [
      {
        message: `The query has a complexity of ${complexity}, above the maximum of ${maximum}`,
        extensions: { code: 'QUERY_TOO_COMPLEX', status: 400 },
      },
    ],
  });

  it('should answer 400 to a query above the limit, and run no resolver', async () => {
    await start(appModule({ maxComplexity: 2 }));

    const answer = await ask('{ orders { id name } }');

    expect([answer.status, answer.body]).toStrictEqual([400, tooComplex(3, 2)]);
    expect(ran).toStrictEqual([]);
    expect(logged).toStrictEqual([]);
  });

  it.each([
    ['a number', '{ costly }', {}, 10],
    ['a function that reads a literal', '{ sized(count: 7) }', {}, 7],
    ['a function that reads a variable', 'query($count: Int!) { sized(count: $count) }', { count: 8 }, 8],
    ['aliases, one by one', '{ a: costly b: costly }', {}, 20],
  ])('should count the complexity declared with %s', async (_case, query, variables, complexity) => {
    await start(appModule({ maxComplexity: 5 }));

    const answer = await ask(query, variables);

    expect([answer.status, answer.body]).toStrictEqual([400, tooComplex(complexity, 5)]);
    expect(ran).toStrictEqual([]);
  });

  it('should count a list by its page size when the application declares it', async () => {
    await start(appModule({ maxComplexity: 40 }));

    const small = await ask('{ pagedOrders(criteria: { pagination: { pageSize: 20 } }) { id name } }');
    const large = await ask('{ pagedOrders(criteria: { pagination: { pageSize: 21 } }) { id name } }');

    expect(small.body.data).toStrictEqual({ pagedOrders: orders });
    expect([large.status, large.body]).toStrictEqual([400, tooComplex(42, 40)]);
    expect(ran).toStrictEqual(['pagedOrders']);
  });

  it('should not let a negative page size pay for the rest of the query', async () => {
    await start(appModule({ maxComplexity: 5 }));

    const answer = await ask('{ pagedOrders(criteria: { pagination: { pageSize: -1000 } }) { id } costly }');

    expect([answer.status, answer.body]).toStrictEqual([400, tooComplex(11, 5)]);
    expect(ran).toStrictEqual([]);
  });

  it('should not count __typename nor introspection', async () => {
    await start(appModule({ maxComplexity: 2 }));

    const typename = await ask('{ __typename orders { __typename id } }');
    const introspection = await ask(getIntrospectionQuery());

    expect(typename.body).toStrictEqual({ data: { __typename: 'Query', orders: [{ __typename: 'Order', id: '1' }] } });
    expect(introspection.status).toBe(200);
    expect(introspection.body.errors).toBeUndefined();
  });

  it('should answer 400 to wrong variables, and run nothing', async () => {
    await start();

    const answer = await ask('query($count: Int!) { sized(count: $count) }', { count: 'many' });

    expect(answer.status).toBe(400);
    expect(answer.body.errors?.map(({ extensions }) => extensions)).toStrictEqual([{ code: 'BAD_USER_INPUT', status: 400 }]);
    expect(answer.body.data).toBeUndefined();
    expect(ran).toStrictEqual([]);
    expect(logged).toStrictEqual([]);
  });

  it('should answer 400 without the cause to a variable that a scalar of the application rejects', async () => {
    await start();

    const answer = await ask('query($sku: Sku!) { bySku(sku: $sku) }', { sku: 'x' });

    expect(answer.status).toBe(400);
    expect(answer.body).toStrictEqual({
      errors: [
        {
          message: 'The request has a value that is not valid.',
          locations: [{ line: 1, column: 7 }],
          extensions: { code: 'INVALID_REQUEST', status: 400 },
        },
      ],
    });
    expect(ran).toStrictEqual([]);
    expect(logged).toStrictEqual([]);
  });

  it('should answer 400 to a query with too many nodes to count, and run nothing', async () => {
    await start();

    // 200 times a fragment of 60 fields: few bytes, more nodes than the library counts.
    const fields = Array.from({ length: 60 }, (_, index) => `a${index}: costly`).join(' ');
    const answer = await ask(`fragment F on Query { ${fields} } { ${'...F '.repeat(200)} }`);

    expect(answer.status).toBe(400);
    expect(answer.body.errors?.map(({ extensions }) => extensions)).toStrictEqual([{ code: 'BAD_USER_INPUT', status: 400 }]);
    expect(ran).toStrictEqual([]);
  });

  it.each(['{ costly }', 'query Costly { costly }'])('should run nothing for %s with an empty operationName', async (query) => {
    await start(appModule({ maxComplexity: 5 }));

    const answer = await post({ query, operationName: '' });

    expect(answer.body.errors).toHaveLength(1);
    expect(answer.body.errors?.[0]?.extensions['code']).not.toBe('INTERNAL_SERVER_ERROR');
    expect(ran).toStrictEqual([]);
  });

  it.each([Number.NaN, 0, -1, Number.POSITIVE_INFINITY, undefined])('should not take %s as maxComplexity', (maxComplexity) => {
    expect(() => GraphqlModule.forRoot({ autoSchemaFile: true, maxComplexity: maxComplexity as number })).toThrow(
      new Error('GraphqlModule: maxComplexity must be a finite number > 0'),
    );
  });

  it('should pass the other options to the driver, and keep the plugins of the application', async () => {
    const plugin = {
      requestDidStart: () =>
        Promise.resolve({
          willSendResponse: ({ response }: { response: { http: { headers: Map<string, string> } } }) => {
            response.http.headers.set('x-plugin', 'ran');
            return Promise.resolve();
          },
        }),
    };
    await start(appModule({ path: '/api', plugins: [plugin] }));

    const answer = await post({ query: '{ orders { id } }' }, {}, '/api');

    expect(answer.body).toStrictEqual({ data: { orders: [{ id: '1' }] } });
    expect(answer.headers.get('x-plugin')).toBe('ran');
  });

  it.each([
    ['after the beforeApplicationShutdown hooks by default', {}, ['hook', 'apollo']],
    ['before them with stopOnApplicationShutdown: false', { stopOnApplicationShutdown: false }, ['apollo', 'hook']],
    ['after them with stopOnApplicationShutdown: true', { stopOnApplicationShutdown: true }, ['hook', 'apollo']],
  ])('should stop Apollo %s', async (_case, graphql, expectedOrder) => {
    const order: string[] = [];
    const plugin = {
      serverWillStart: () => Promise.resolve({ drainServer: () => Promise.resolve(void order.push('apollo')) }),
    };
    @Module({})
    class HookModule implements BeforeApplicationShutdown {
      beforeApplicationShutdown(): void {
        order.push('hook');
      }
    }
    await start(appModule({ plugins: [plugin], ...graphql }, [HookModule]));

    await app!.close();
    app = undefined;

    expect(order).toStrictEqual(expectedOrder);
  });

  it('should answer a request that is running when the shutdown starts', async () => {
    let release = () => {};
    gate = new Promise((resolve) => (release = resolve));
    await start();
    const answer = ask('{ slow }');
    await vi.waitFor(() => expect(ran).toStrictEqual(['slow']));

    const closed = app!.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();

    expect((await answer).body).toStrictEqual({ data: { slow: true } });
    await closed;
    app = undefined;
  });
});

import 'reflect-metadata';

import { ApplicationException, type ILogger } from '@jsisques/ddd-kit/application';
import { Criteria, DomainException, FilterFieldRegistry } from '@jsisques/ddd-kit/domain';
import { ForbiddenException, InvalidRequestException, UnauthenticatedException, type IParseCriteriaOptions } from '@jsisques/ddd-kit/transport';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Global,
  HttpException,
  InternalServerErrorException,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  type INestApplication,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { ExternalContextCreator, NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContextModule } from '../context/index.js';
import { LoggingModule, NestPinoLogger } from '../logging/index.js';
import { HttpErrorsModule, LOGGER, ProblemDetailsValidationPipe, QueryCriteria } from './index.js';

class PlantNotFound extends DomainException {
  constructor() {
    super('PLANT_NOT_FOUND', 'No plant with that id');
  }
}

class PlantTaken extends ApplicationException {
  constructor() {
    super('PLANT_TAKEN', 'The plant is taken');
  }
}

class Unregistered extends DomainException {
  constructor() {
    super('UNREGISTERED', 's3cret domain detail');
  }
}

interface ISchemaIssue {
  message: string;
  path?: (string | { key: string })[];
  code?: unknown;
}

// A Standard Schema written by hand.
const schema = (validate: (value: unknown) => ISchemaIssue[] | { value: unknown }) => ({
  '~standard': {
    version: 1 as const,
    vendor: 'test',
    validate: (value: unknown) => {
      const result = validate(value);
      return Array.isArray(result) ? { issues: result } : result;
    },
  },
});

const invalid = (...issues: ISchemaIssue[]) => schema(() => issues);

const asNumber = schema((value) => (Number.isNaN(Number(value)) ? [{ message: 'not a number' }] : { value: Number(value) }));

const criteriaOptions: IParseCriteriaOptions = { fields: new FilterFieldRegistry({ name: ['eq'] }), defaultPageSize: 20, maxPageSize: 50 };

const typedCriteriaOptions: IParseCriteriaOptions = {
  fields: new FilterFieldRegistry({ name: { type: 'string', operators: ['eq', 'in'] }, height: 'number', edible: 'boolean', plantedAt: 'date' }),
  defaultPageSize: 20,
  maxPageSize: 50,
};

const typedCriteria: Criteria[] = [];

const raised = new Map<string, () => unknown>(
  Object.entries({
    domain: () => new PlantNotFound(),
    application: () => new PlantTaken(),
    transport: () => new UnauthenticatedException(),
    override: () => new ForbiddenException(),
    unregistered: () => new Unregistered(),
    'not-found': () => new NotFoundException('No such thing'),
    messages: () => new BadRequestException(['first', 'second']),
    internal: () => new InternalServerErrorException(['s3cret one', 's3cret two']),
    teapot: () => new HttpException('s3cret', 503),
    redirect: () => new HttpException('moved', 302),
    unknown: () => new Error('s3cret message'),
    'status-code': () => Object.assign(new Error('s3cret message'), { statusCode: 404 }),
    string: () => 's3cret string',
  }),
);

@Controller()
class PlantController {
  @Get('raise/:what')
  raise(@Param('what') what: string): never {
    const build = raised.get(what);
    if (typeof build !== 'function') throw new Error('unknown case');
    throw build();
  }

  @Get('partial')
  partial(@Res() res: { raw?: NodeJS.WritableStream }) {
    const raw = (res.raw ?? res) as import('node:http').ServerResponse;
    raw.writeHead(200);
    raw.write('partial', () => {});
    throw new Error('after the headers');
  }

  @Post('body')
  body(@Body({ schema: invalid({ message: 'required' }, { message: 'too short', path: ['a/b', { key: 'c~d' }], code: 'too_small' }) }) body: unknown) {
    return body;
  }

  @Post('property')
  property(@Body('address', { schema: invalid({ message: 'required' }, { message: 'bad', path: ['city'], code: 'invalid_type' }) }) address: unknown) {
    return address;
  }

  @Get('query')
  query(@Query({ schema: invalid({ message: 'bad page', path: ['page'], code: 'invalid_type' }, { message: 'bad size', path: [{ key: 'size' }], code: 7 }, { message: 'bad query' }) }) query: unknown) {
    return query;
  }

  @Get('named-query')
  namedQuery(@Query('page', { schema: invalid({ message: 'first', code: 'too_small' }, { message: 'second' }) }) page: unknown) {
    return page;
  }

  @Get('params/:id')
  params(@Param('id', { schema: asNumber }) id: number) {
    return { id };
  }

  @Get('whole-params/:id')
  wholeParams(@Param({ schema: invalid({ message: 'bad id', path: ['id'], code: 'invalid_format' }) }) params: unknown) {
    return params;
  }

  @Post('untouched/:id')
  untouched(@Body() body: unknown, @Query('q') q: unknown, @Param('id') id: unknown) {
    return { body, q, id };
  }

  @Get('criteria')
  criteria(@QueryCriteria(criteriaOptions) criteria: Criteria) {
    return { filters: criteria.filters, sorts: criteria.sorts, pagination: criteria.pagination, isCriteria: criteria instanceof Criteria };
  }

  @Get('typed-criteria')
  typedCriteria(@QueryCriteria(typedCriteriaOptions) criteria: Criteria) {
    typedCriteria.push(criteria);
    return {};
  }
}

const logged: { level: string; message: string; fields: Record<string, unknown> }[] = [];
const fakeLogger: ILogger = { log: (level, message, fields = {}) => void logged.push({ level, message, fields }) };

@Global()
@Module({ providers: [{ provide: LOGGER, useValue: fakeLogger }], exports: [LOGGER] })
class LoggerModule {}

@Module({ imports: [HttpErrorsModule.forFeature({ PLANT_NOT_FOUND: 404 })], controllers: [PlantController] })
class PlantModule {}

@Module({ imports: [HttpErrorsModule.forFeature({ PLANT_NOT_FOUND: 404, PLANT_TAKEN: 409 })] })
class OtherModule {}

@Module({
  imports: [LoggerModule, HttpErrorsModule.forRoot({ statuses: { PLANT_TAKEN: 409, FORBIDDEN: 404 } }), PlantModule, OtherModule],
})
class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(() => {
        throw new PlantNotFound();
      })
      .forRoutes('guarded');
  }
}

const adapters = [
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter({ bodyLimit: 102_400 })],
] as const;

const start = async (module: object, adapter: () => ExpressAdapter | FastifyAdapter) => {
  const app = await NestFactory.create(module as never, adapter(), { logger: false, abortOnError: false });
  await app.listen(0, '127.0.0.1');
  return { app, url: await app.getUrl() };
};

describe.each(adapters)('HttpErrorsModule on %s', (_name, adapter) => {
  let app: INestApplication;
  let url: string;

  beforeAll(async () => {
    ({ app, url } = await start(AppModule, adapter));
  });

  afterAll(() => app.close());

  beforeEach(() => {
    logged.length = 0;
    typedCriteria.length = 0;
  });

  const call = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(url + path, { redirect: 'manual', ...init });
    const type = response.headers.get('content-type') ?? '';
    const text = await response.text();
    return { status: response.status, type, text, body: JSON.parse(text) as Record<string, unknown> };
  };

  const post = (path: string, body: string) => call(path, { method: 'POST', body, headers: { 'content-type': 'application/json' } });

  const problem = (status: number, code: string, title: string, detail: string, instance: string) => ({
    type: 'about:blank',
    title,
    status,
    detail,
    instance,
    code,
  });

  it.each([
    ['domain', 404, 'PLANT_NOT_FOUND', 'Not Found', 'No plant with that id'],
    ['application', 409, 'PLANT_TAKEN', 'Conflict', 'The plant is taken'],
    ['transport', 401, 'UNAUTHENTICATED', 'Unauthorized', new UnauthenticatedException().message],
    ['override', 404, 'FORBIDDEN', 'Not Found', new ForbiddenException().message],
  ])('should answer a %s exception with Problem Details and not log it', async (what, status, code, title, detail) => {
    const response = await call(`/raise/${what}?token=s3cret`);

    expect(response.status).toBe(status);
    expect(response.type).toContain('application/problem+json');
    expect(response.body).toStrictEqual(problem(status, code, title, detail, `/raise/${what}`));
    expect(logged).toStrictEqual([]);
  });

  it('should keep the status and the list of messages of an HttpException', async () => {
    const single = await call('/raise/not-found');
    const list = await call('/raise/messages');

    expect(single.status).toBe(404);
    expect(single.type).toContain('application/problem+json');
    expect(single.body).toStrictEqual(problem(404, 'NOT_FOUND', 'Not Found', 'No such thing', '/raise/not-found'));
    expect(list.status).toBe(400);
    expect(list.body).toStrictEqual({
      ...problem(400, 'BAD_REQUEST', 'Bad Request', 'Bad Request Exception', '/raise/messages'),
      errors: [{ detail: 'first' }, { detail: 'second' }],
    });
    expect(logged).toStrictEqual([]);
  });

  it.each([
    ['internal', 500, 'INTERNAL_SERVER_ERROR', 'Internal Server Error'],
    ['teapot', 503, 'SERVICE_UNAVAILABLE', 'Service Unavailable'],
    ['unregistered', 500, 'UNREGISTERED', 'Internal Server Error'],
    ['unknown', 500, 'INTERNAL_ERROR', 'Internal Server Error'],
    ['status-code', 500, 'INTERNAL_ERROR', 'Internal Server Error'],
    ['string', 500, 'INTERNAL_ERROR', 'Internal Server Error'],
  ])('should hide the %s error and log it once', async (what, status, code, title) => {
    const response = await call(`/raise/${what}?token=s3cret`);

    expect(response.status).toBe(status);
    expect(response.type).toContain('application/problem+json');
    expect(response.body).toStrictEqual(problem(status, code, title, 'An unexpected error occurred.', `/raise/${what}`));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ level: 'error', fields: { code, status, method: 'GET', path: `/raise/${what}` } });
    expect(logged[0]?.fields).toHaveProperty('error');
    expect(JSON.stringify(logged[0]?.fields['path'])).not.toContain('s3cret');
  });

  it('should leave a status that is not an error to NestJS', async () => {
    const response = await call('/raise/redirect');

    expect(response.status).toBe(302);
    expect(response.body).toStrictEqual({ statusCode: 302, message: 'moved' });
  });

  it('should answer a route that does not exist', async () => {
    const response = await call('/nothing');

    expect(response.status).toBe(404);
    expect(response.type).toContain('application/problem+json');
    expect(response.body).toStrictEqual(problem(404, 'NOT_FOUND', 'Not Found', 'Cannot GET /nothing', '/nothing'));
  });

  it('should answer an exception of a middleware', async () => {
    const response = await call('/guarded');

    expect(response.status).toBe(404);
    expect(response.type).toContain('application/problem+json');
    expect(response.body).toMatchObject({ code: 'PLANT_NOT_FOUND', instance: '/guarded' });
  });

  it('should answer malformed JSON with 400', async () => {
    const response = await post('/body', '{"a":');

    expect(response.status).toBe(400);
    expect(response.type).toContain('application/problem+json');
    expect(response.body).toMatchObject({ code: 'BAD_REQUEST', status: 400, instance: '/body' });
    expect(logged).toStrictEqual([]);
  });

  it('should answer a body that is too large with 413', async () => {
    // Just over the 100 kB of both adapters: the server closes early, and a client still sending would get a reset.
    const response = await post('/body', JSON.stringify({ a: 'x'.repeat(103_000) }));

    expect(response.status).toBe(413);
    expect(response.type).toContain('application/problem+json');
    expect(response.body).toMatchObject({ code: 'PAYLOAD_TOO_LARGE', status: 413, instance: '/body' });
    expect(logged).toStrictEqual([]);
  });

  it('should leave a response whose headers are sent to NestJS', async () => {
    const response = await fetch(`${url}/partial`);

    expect(response.status).toBe(200);
    await expect(response.text()).rejects.toThrow();
    expect(logged).toStrictEqual([]);
  });

  const invalidRequest = (instance: string, count: number, errors: object[]) => ({
    ...problem(400, 'INVALID_REQUEST', 'Bad Request', `The request is not valid: ${count} ${count === 1 ? 'problem' : 'problems'}`, instance),
    errors,
  });

  it('should report every issue of a body with its JSON Pointer', async () => {
    const response = await post('/body', '{}');

    expect(response.status).toBe(400);
    expect(response.body).toStrictEqual(
      invalidRequest('/body', 2, [
        { pointer: '#', detail: 'required' },
        { pointer: '#/a~1b/c~0d', detail: 'too short', code: 'too_small' },
      ]),
    );
  });

  it('should start the pointer at the body property the decorator names', async () => {
    const response = await post('/property', '{}');

    expect(response.body).toStrictEqual(
      invalidRequest('/property', 2, [
        { pointer: '#/address', detail: 'required' },
        { pointer: '#/address/city', detail: 'bad', code: 'invalid_type' },
      ]),
    );
  });

  it('should name the query parameters', async () => {
    const whole = await call('/query');
    const named = await call('/named-query?page=x');

    expect(whole.status).toBe(400);
    expect(whole.body).toStrictEqual(
      invalidRequest('/query', 3, [{ parameter: 'page', detail: 'bad page', code: 'invalid_type' }, { parameter: 'size', detail: 'bad size' }, { detail: 'bad query' }]),
    );
    expect(named.body).toStrictEqual(
      invalidRequest('/named-query', 2, [
        { parameter: 'page', detail: 'first', code: 'too_small' },
        { parameter: 'page', detail: 'second' },
      ]),
    );
  });

  it('should validate path parameters', async () => {
    const valid = await call('/params/7');
    const named = await call('/params/x');
    const whole = await call('/whole-params/x');

    expect(valid.body).toStrictEqual({ id: 7 });
    expect(named.body).toStrictEqual(invalidRequest('/params/x', 1, [{ parameter: 'id', detail: 'not a number' }]));
    expect(whole.body).toStrictEqual(invalidRequest('/whole-params/x', 1, [{ parameter: 'id', detail: 'bad id', code: 'invalid_format' }]));
  });

  it('should leave the parameters without a schema untouched', async () => {
    const response = await post('/untouched/7?q=a', '{"any":"thing"}');

    expect(response.status).toBe(201);
    expect(response.body).toStrictEqual({ body: { any: 'thing' }, q: 'a', id: '7' });
  });

  it('should give the handler the Criteria of the raw query string', async () => {
    const response = await call('/criteria?filter[name][eq]=fern&sort=-name&page=2&pageSize=10');

    expect(response.body).toStrictEqual({
      filters: [{ field: 'name', operator: 'eq', value: 'fern' }],
      sorts: [{ field: 'name', direction: 'desc' }],
      pagination: { page: 2, pageSize: 10 },
      isCriteria: true,
    });
    expect((await call('/criteria')).body).toStrictEqual({ filters: [], sorts: [], pagination: { page: 1, pageSize: 20 }, isCriteria: true });
  });

  it('should answer an invalid criteria with every issue', async () => {
    const response = await call('/criteria?filter[age][eq]=1&pageSize=100');

    expect(response.status).toBe(400);
    expect(response.type).toContain('application/problem+json');
    expect(response.body).toMatchObject({ code: 'INVALID_REQUEST', instance: '/criteria' });
    expect((response.body['errors'] as { parameter: string }[]).map((error) => error.parameter)).toStrictEqual([
      'filter[age][eq]',
      'pageSize',
    ]);
  });

  it('should convert the filters of the fields declared by their type', async () => {
    const response = await call('/typed-criteria?filter[height][gt]=10&filter[edible][eq]=true&filter[plantedAt][gte]=2026-01-02');

    expect(response.status).toBe(200);
    expect(typedCriteria.map(({ filters }) => filters)).toStrictEqual([
      [
        { field: 'height', operator: 'gt', value: 10 },
        { field: 'edible', operator: 'eq', value: true },
        { field: 'plantedAt', operator: 'gte', value: new Date('2026-01-02') },
      ],
    ]);
  });

  it.each([
    ['plantedAt', 'gte', 'yesterday', 'NOT_A_DATE'],
    ['height', 'gt', 'tall', 'NOT_A_NUMBER'],
    ['edible', 'eq', 'maybe', 'NOT_A_BOOLEAN'],
    ['name', 'contains', 'fern', 'OPERATOR_NOT_ALLOWED'],
  ])('should reject filter[%s][%s]=%s of a typed field with %s, before the handler', async (field, operator, value, code) => {
    const response = await call(`/typed-criteria?filter[${field}][${operator}]=${value}`);

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ code: 'INVALID_REQUEST', errors: [{ parameter: `filter[${field}][${operator}]`, code }] });
    expect(typedCriteria).toStrictEqual([]);
  });
});

@Controller()
class OneRouteController {
  @Get('fail')
  fail(): never {
    throw new Error('broken');
  }
}

describe.each(adapters)('HttpErrorsModule options on %s', (_name, adapter) => {
  it('should build the type from the code with typeFor', async () => {
    @Module({ imports: [HttpErrorsModule.forRoot({ typeFor: (code) => `urn:${code}` })] })
    class App {}
    const { app, url } = await start(App, adapter);

    const body = await (await fetch(`${url}/nothing`)).json();
    await app.close();

    expect(body).toMatchObject({ type: 'urn:NOT_FOUND', code: 'NOT_FOUND' });
  });
});

describe.each(adapters)('logging of HttpErrorsModule on %s', (_name, adapter) => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should write to the console with the correlation id when there is no logger', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    @Module({ imports: [ContextModule, HttpErrorsModule.forRoot()], controllers: [OneRouteController] })
    class App {}
    const { app, url } = await start(App, adapter);

    await fetch(`${url}/fail`, { headers: { 'x-correlation-id': 'bad-1' } });
    await app.close();

    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[0]).toContain('"correlationId":"bad-1"');
    expect(error.mock.calls[0]?.[0]).toContain('broken');
  });

  it('should write one entry through LoggingModule, and NestJS none', async () => {
    const entries: Record<string, unknown>[] = [];
    const destination = { write: (line: string) => void entries.push(JSON.parse(line) as Record<string, unknown>) };

    @Module({ imports: [ContextModule, LoggingModule.forRoot({ destination }), HttpErrorsModule.forRoot()], controllers: [OneRouteController] })
    class App {}
    const app = await NestFactory.create(App, adapter(), { bufferLogs: true, abortOnError: false });
    app.useLogger(app.get(NestPinoLogger));
    await app.listen(0, '127.0.0.1');
    entries.length = 0;

    await fetch(`${await app.getUrl()}/fail`, { headers: { 'x-correlation-id': 'bad-1' } });
    await app.close();

    const errors = entries.filter((entry) => entry['level'] === 50);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ correlationId: 'bad-1', code: 'INTERNAL_ERROR', error: { message: 'broken' } });
  });
});

describe('HttpErrorsModule', () => {
  // The way @nestjs/graphql runs its resolvers. In NestJS, a filter that returns nothing outside HTTP
  // leaves the exception to the default handler of the transport, in microservices too.
  it.each(['graphql', 'rpc'])('should leave the exceptions of a %s context to NestJS', async (type) => {
    const app = await NestFactory.create(AppModule, new ExpressAdapter(), { logger: false });
    await app.init();
    const error = new PlantNotFound();
    const resolver = {
      resolve: () => {
        throw error;
      },
    };
    const run = app
      .get(ExternalContextCreator)
      .create(resolver, resolver.resolve, 'resolve', undefined, undefined, undefined, undefined, undefined, type);

    await expect(run({}, { id: '1' }, {}, {})).rejects.toBe(error);
    await app.close();
  });

  it('should export the pipe for one route', async () => {
    const rejected = new ProblemDetailsValidationPipe().transform({}, { type: 'body', schema: invalid({ message: 'no' }) });

    await expect(rejected).rejects.toStrictEqual(new InvalidRequestException([{ pointer: '#', detail: 'no' }]));
  });

  const compile = (rootStatuses: Record<string, number>, ...features: Record<string, number>[]) =>
    Test.createTestingModule({
      imports: [HttpErrorsModule.forRoot({ statuses: rootStatuses }), ...features.map((statuses) => HttpErrorsModule.forFeature(statuses))],
    }).compile();

  it.each([
    ['two features', {}, [{ PLANT_TAKEN: 409 }, { PLANT_TAKEN: 422 }]],
    ['the root and a feature', { PLANT_TAKEN: 409 }, [{ PLANT_TAKEN: 422 }]],
  ])('should not start when %s give a code different statuses', async (_name, root, features) => {
    await expect(compile(root, ...features)).rejects.toThrow(/PLANT_TAKEN.*(409.*422|422.*409)/);
  });

  it('should accept the same status declared twice', async () => {
    await expect(compile({ PLANT_TAKEN: 409 }, { PLANT_TAKEN: 409 }, { PLANT_TAKEN: 409 })).resolves.toBeDefined();
  });
});

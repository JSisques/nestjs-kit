import 'reflect-metadata';

import { createServer, IncomingMessage } from 'node:http';
import { Socket, type AddressInfo } from 'node:net';

import { runWithMessage, type ILogger } from '@jsisques/ddd-kit/application';
import { Controller, Get, Inject, Injectable, Logger, Module, Req, Res, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ContextModule } from '../context/index.js';
import { LOGGER, LoggingModule, NestPinoLogger, type ILoggingOptions } from './index.js';

type Entry = Record<string, unknown>;

const entries: Entry[] = [];
const destination = { write: (line: string) => void entries.push(JSON.parse(line) as Entry) };
const byMessage = (msg: string): Entry | undefined => entries.find((entry) => entry['msg'] === msg);

beforeEach(() => {
  entries.length = 0;
});

const open = async (options: ILoggingOptions = {}) => {
  const module = await Test.createTestingModule({ imports: [LoggingModule.forRoot({ destination, ...options })] }).compile();
  return { logger: module.get<ILogger>(LOGGER), nest: module.get(NestPinoLogger) };
};

const inRequest = (correlationId: string, fn: () => void) =>
  runWithMessage({ context: { correlationId, causationId: null, userId: null, tenantId: null }, messageId: null }, fn);

@Injectable()
class Settings {
  readonly level = 'warn';
}

@Module({ providers: [Settings], exports: [Settings] })
class SettingsModule {}

@Injectable()
class Consumer {
  constructor(@Inject(LOGGER) readonly logger: ILogger) {}
}

@Module({ providers: [Consumer] })
class FeatureModule {}

describe('LoggingModule', () => {
  it('should provide the ILogger to every module with forRoot', async () => {
    const module = await Test.createTestingModule({ imports: [LoggingModule.forRoot({ destination }), FeatureModule] }).compile();

    module.get(Consumer, { strict: false }).logger.log('warn', 'hello', { order: 1 });

    expect(byMessage('hello')).toMatchObject({ level: 40, order: 1 });
  });

  it('should take its options from a factory with forRootAsync', async () => {
    const module = await Test.createTestingModule({
      imports: [
        LoggingModule.forRootAsync({
          imports: [SettingsModule],
          inject: [Settings],
          useFactory: async (settings: Settings) => ({ level: settings.level, destination }),
        }),
        FeatureModule,
      ],
    }).compile();
    const { logger } = module.get(Consumer, { strict: false });

    logger.log('info', 'quiet');
    logger.log('error', 'loud');
    module.get(NestPinoLogger).warn('nest');

    expect(entries.map((entry) => entry['msg'])).toStrictEqual(['loud', 'nest']);
  });

  it('should write info and above by default', async () => {
    const { logger, nest } = await open();

    nest.debug('hidden');
    logger.log('info', 'i');
    logger.log('warn', 'w');
    logger.log('error', 'e');

    expect(entries.map((entry) => [entry['msg'], entry['level']])).toStrictEqual([['i', 30], ['w', 40], ['e', 50]]);
  });

  it('should write a debug entry when the level allows it', async () => {
    const { logger } = await open({ level: 'debug' });

    logger.log('debug', 'cache miss', { key: 'plant-1' });

    expect(byMessage('cache miss')).toMatchObject({ level: 20, key: 'plant-1' });
  });

  it('should write an Error of a top-level field with its type, message and stack', async () => {
    const { logger } = await open();
    const error = new TypeError('boom');

    logger.log('error', 'failed', { error });

    expect(byMessage('failed')?.['error']).toMatchObject({ type: 'TypeError', message: 'boom', stack: error.stack });
  });

  it('should never throw, whatever the fields hold', async () => {
    const { logger, nest } = await open();
    const circular: Entry = { name: 'loop' };
    circular['self'] = circular;
    const hostile = {
      get value(): never {
        throw new Error('getter');
      },
    };

    logger.log('info', 'circular', { circular });
    logger.log('info', 'bigint', { total: 10n });
    logger.log('info', 'getter', hostile);
    logger.log('info', 'nested getter', { hostile });
    nest.log(hostile, 'Ctx');

    expect(byMessage('circular')?.['circular']).toMatchObject({ name: 'loop' });
    expect(byMessage('bigint')?.['total']).toBe(10);
    expect(byMessage('getter')?.['fields']).toBe('[unserializable fields]');
    expect(byMessage('nested getter')?.['fields']).toBe('[unserializable fields]');
    expect(entries).toHaveLength(5);
  });

  it('should hide the credential headers by default', async () => {
    const { logger, nest } = await open();
    const headers = { authorization: 'secret', cookie: 'secret', 'set-cookie': ['secret'], accept: 'text/plain' };
    const hidden = { authorization: '[Redacted]', cookie: '[Redacted]', 'set-cookie': '[Redacted]', accept: 'text/plain' };

    logger.log('info', 'top', headers);
    logger.log('info', 'headers', { headers });
    logger.log('info', 'request', { req: { headers } });
    logger.log('info', 'error', { error: Object.assign(new Error('x'), { headers }) });
    nest.log({ headers }, 'Ctx');

    expect(byMessage('top')).toMatchObject(hidden);
    expect(byMessage('headers')?.['headers']).toStrictEqual(hidden);
    expect(byMessage('request')?.['req']).toStrictEqual({ headers: hidden });
    expect(byMessage('error')?.['error']).toMatchObject({ headers: hidden });
    expect(JSON.stringify(entries)).not.toContain('secret');
    expect(headers.authorization).toBe('secret');
  });

  it('should hide the raw headers of a Node request', async () => {
    const { logger, nest } = await open();
    const req = { rawHeaders: ['Authorization', 's3cret'] };

    logger.log('info', 'top', req);
    logger.log('info', 'nested', { req });
    nest.log({ req });

    expect(entries).toHaveLength(3);
    expect(JSON.stringify(entries)).not.toContain('s3cret');
  });

  it('should summarize the response that a Node client receives, which has no URL', async () => {
    const { logger } = await open();
    const response = new IncomingMessage(new Socket());
    response.headers = { 'content-type': 'text/plain' };

    logger.log('info', 'client response', { response });

    expect(byMessage('client response')?.['response']).toMatchObject({ headers: { 'content-type': 'text/plain' } });
  });

  it('should keep the fields that are not plain objects', async () => {
    const { logger } = await open();

    logger.log('info', 'values', { date: new Date(0), url: new URL('http://a.test/b'), order: { at: new Date(0) } });

    expect(byMessage('values')).toMatchObject({ date: '1970-01-01T00:00:00.000Z', url: 'http://a.test/b', order: { at: '1970-01-01T00:00:00.000Z' } });
  });

  it('should write the cause of an error logged by NestJS', async () => {
    const { nest } = await open();

    nest.error(new Error('outer', { cause: new Error('root') }));

    expect(byMessage('outer')?.['stack']).toContain('caused by: Error: root');
  });

  it('should add the redact paths of the application to the defaults', async () => {
    const { logger } = await open({ redact: ['user.password'] });

    logger.log('info', 'login', { user: { password: 'secret' }, headers: { cookie: 'secret' } });

    expect(byMessage('login')).toMatchObject({ user: { password: '[Redacted]' }, headers: { cookie: '[Redacted]' } });
  });

  it('should add the correlation id of the request, over a field with the same name', async () => {
    const { logger, nest } = await open();

    inRequest('req-1', () => {
      logger.log('info', 'port', { correlationId: 'mine' });
      nest.log('nest');
    });
    logger.log('info', 'outside');

    expect(byMessage('port')?.['correlationId']).toBe('req-1');
    expect(byMessage('nest')?.['correlationId']).toBe('req-1');
    expect(byMessage('outside')).not.toHaveProperty('correlationId');
  });

  it('should map the NestJS levels, with the context and the stack in fields', async () => {
    const { nest } = await open({ level: 'trace' });
    const stack = 'Error: x\n    at run (file.js:1:2)';
    const error = new Error('thrown');

    nest.log('log', 'Ctx');
    nest.warn('warn', 'Ctx');
    nest.debug('debug', 'Ctx');
    nest.verbose('verbose', 'Ctx');
    nest.fatal('fatal', 'Ctx');
    nest.error('with stack and context', stack, 'Ctx');
    nest.error('with stack', stack);
    nest.error('with context', 'Ctx');
    nest.error(error, undefined, 'Ctx');
    nest.log('first', 'second', 'Ctx');

    expect(entries.map((entry) => entry['level'])).toStrictEqual([30, 40, 20, 10, 60, 50, 50, 50, 50, 30, 30]);
    expect(byMessage('log')?.['context']).toBe('Ctx');
    expect(byMessage('with stack and context')).toMatchObject({ context: 'Ctx', stack });
    expect(byMessage('with stack')).toMatchObject({ stack });
    expect(byMessage('with stack')).not.toHaveProperty('context');
    expect(byMessage('with context')).toMatchObject({ context: 'Ctx' });
    expect(byMessage('with context')).not.toHaveProperty('stack');
    expect(byMessage('thrown')).toMatchObject({ context: 'Ctx', stack: error.stack });
    expect(byMessage('first')?.['context']).toBe('Ctx');
    expect(byMessage('second')?.['context']).toBe('Ctx');
  });
});

describe('LoggingModule with a plain Node server', () => {
  it('should summarize a whole request without its query string, with the address of the client', async () => {
    const { logger, nest } = await open();
    const server = createServer((req, res) => {
      logger.log('info', 'whole request', { req });
      logger.log('info', 'request as fields', req as unknown as Entry);
      nest.log({ req });
      nest.log(req);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/reset?token=abc123`);
    } finally {
      server.close();
    }

    const summary = { method: 'GET', url: '/reset', remoteAddress: '127.0.0.1', remotePort: expect.any(Number) as number };
    expect(byMessage('whole request')?.['req']).toMatchObject(summary);
    expect(byMessage('request as fields')).toMatchObject(summary);
    expect(entries).toHaveLength(4);
    expect(JSON.stringify(entries)).not.toContain('abc123');
  });
});

const waiting: (() => void)[] = [];

// Holds each request until both have arrived, so the two runs overlap.
const meet = (): Promise<void> =>
  new Promise((resolve) => {
    waiting.push(resolve);
    if (waiting.length === 2) waiting.splice(0).forEach((release) => release());
  });

@Controller()
class OrderController {
  constructor(
    @Inject(LOGGER) private readonly logger: ILogger,
    @Inject(NestPinoLogger) private readonly nest: NestPinoLogger,
  ) {}

  @Get('whole-request/:id')
  wholeRequest(@Req() req: object, @Res({ passthrough: true }) res: { header(name: string, value: string): unknown }) {
    res.header('set-cookie', 'sid=s3cret');
    this.logger.log('info', 'whole request', { req, res });
    this.logger.log('info', 'request as fields', req as Record<string, unknown>);
    this.nest.log({ req });
    this.nest.log(req);
  }

  @Get('orders')
  async orders() {
    await meet();
    this.logger.log('info', 'handled');
    new Logger('Orders').log('from nest');
    return {};
  }

  @Get('fail')
  fail(): never {
    throw new Error('broken');
  }
}

@Module({ imports: [ContextModule, LoggingModule.forRoot({ destination })], controllers: [OrderController] })
class AppModule {}

describe.each([
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
])('LoggingModule in an application on %s', (name, adapter) => {
  let app: INestApplication;
  let url: string;
  const startup: Entry[] = [];

  beforeAll(async () => {
    entries.length = 0;
    app = await NestFactory.create(AppModule, adapter(), { bufferLogs: true });
    app.useLogger(app.get(NestPinoLogger));
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
    startup.push(...entries);
  });

  afterAll(async () => {
    await app.close();
    Logger.overrideLogger(false);
  });

  it('should write the own logs of NestJS', () => {
    expect(startup).toContainEqual(expect.objectContaining({ context: 'NestApplication', level: 30 }));
    expect(startup.every((entry) => !('correlationId' in entry))).toBe(true);
  });

  it('should give each of two overlapping requests its own correlation id', async () => {
    await Promise.all(['one', 'two'].map((id) => fetch(`${url}/orders`, { headers: { 'x-correlation-id': id } })));

    for (const msg of ['handled', 'from nest']) {
      const ids = entries.filter((entry) => entry['msg'] === msg).map((entry) => entry['correlationId']);
      expect(ids.sort()).toStrictEqual(['one', 'two']);
    }
  });

  it('should summarize a whole request or response, without its credentials', async () => {
    await fetch(`${url}/whole-request/1`, { headers: { authorization: 's3cret', cookie: 'sid=s3cret' } });

    expect(byMessage('whole request')).toMatchObject({
      req: { method: 'GET', url: '/whole-request/1', headers: { authorization: '[Redacted]', cookie: '[Redacted]' } },
      // pino gives no status until the headers are sent.
      res: { statusCode: null },
    });
    expect(byMessage('request as fields')).toMatchObject({ method: 'GET', url: '/whole-request/1' });
    expect(entries).toHaveLength(4);
    expect(JSON.stringify(entries)).not.toContain('s3cret');
  });

  it('should summarize a whole request without its query string, with the address of the client', async () => {
    await fetch(`${url}/whole-request/1?token=abc123`);

    const summary = {
      // Fastify gives each request an id.
      ...(name === 'Fastify' ? { id: expect.any(String) as string } : {}),
      method: 'GET',
      url: '/whole-request/1',
      headers: expect.any(Object) as object,
      remoteAddress: '127.0.0.1',
      remotePort: expect.any(Number) as number,
    };
    const [inField, asFields, nestInField, nestAsFields] = entries;
    expect(inField?.['req']).toStrictEqual(summary);
    expect(asFields).toMatchObject(summary);
    expect(nestInField?.['req']).toStrictEqual(summary);
    expect(nestAsFields).toMatchObject(summary);
    for (const entry of [asFields, nestAsFields]) {
      expect(entry).not.toHaveProperty('query');
      expect(entry).not.toHaveProperty('params');
    }
    expect(JSON.stringify(entries)).not.toContain('abc123');
  });

  it('should write an unhandled exception with its stack and correlation id', async () => {
    await fetch(`${url}/fail`, { headers: { 'x-correlation-id': 'bad-1' } });

    expect(byMessage('broken')).toMatchObject({ level: 50, context: 'ExceptionsHandler', correlationId: 'bad-1' });
    expect(byMessage('broken')?.['stack']).toContain('at ');
  });
});

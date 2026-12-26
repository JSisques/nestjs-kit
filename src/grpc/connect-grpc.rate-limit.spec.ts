import 'reflect-metadata';

import { Metadata, status as GrpcStatus, type ServerDuplexStream } from '@grpc/grpc-js';
import { UnauthenticatedException } from '@jsisques/ddd-kit/transport';
import { BadRequestException, Controller, Get, Module, type Type } from '@nestjs/common';
import { GrpcMethod, GrpcStreamCall, GrpcStreamMethod } from '@nestjs/microservices';
import { map, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContextModule } from '../context/index.js';
import { HealthModule } from '../health/index.js';
import { HttpErrorsModule } from '../http/index.js';
import { RateLimit, RateLimitModule, SkipRateLimit, type IRateLimitOptions } from '../rate-limit/index.js';
import {
  adapters,
  clientOf,
  create,
  logged,
  LoggerModule,
  notesClient,
  seen,
  statusDetails,
  type INote,
  type ISeen,
  type IStarted,
} from './testing.fixture.js';

const ran: string[] = [];

@Controller()
class NotesController {
  @Get('notes')
  list(): string {
    return 'notes';
  }

  @GrpcMethod('Notes')
  unary(note: INote): ISeen {
    ran.push('unary');
    return seen(note);
  }

  @SkipRateLimit()
  @GrpcMethod('Notes')
  open(note: INote): ISeen {
    ran.push('open');
    return seen(note);
  }

  // With the package, as NestJS also accepts it.
  @RateLimit({ limit: 1, windowMs: 60_000 })
  @GrpcMethod('notes.v1.Notes')
  serverStream(note: INote): ISeen {
    ran.push('serverStream');
    return seen(note);
  }

  @GrpcStreamMethod('Notes')
  bidi(notes: Observable<INote>): Observable<ISeen> {
    ran.push('bidi');
    return notes.pipe(map(seen));
  }

  @GrpcStreamCall('Notes')
  raw(call: ServerDuplexStream<INote, ISeen>): void {
    ran.push('raw');
    call.on('end', () => call.end());
    call.resume();
  }
}

const { OK, RESOURCE_EXHAUSTED } = GrpcStatus;

const withMetadata = (values: Record<string, string>): Metadata => {
  const metadata = new Metadata();
  for (const [key, value] of Object.entries(values)) metadata.set(key, value);
  return metadata;
};

describe.each(adapters)('connectGrpc with RateLimitModule on %s', (_name, adapter) => {
  let started: IStarted | undefined;
  let api: ReturnType<typeof notesClient>;

  const start = async (options: Partial<IRateLimitOptions> = {}, controller: Type = NotesController) => {
    @Module({
      imports: [ContextModule, LoggerModule, HttpErrorsModule.forRoot(), HealthModule.forRoot(), RateLimitModule.forRoot({ limit: 2, windowMs: 60_000, ...options })],
      controllers: [controller],
    })
    class AppModule {}
    started = await create(AppModule, { adapter, options: { reflection: true } });
    await started.app.startAllMicroservices();
    await started.app.listen(0, '127.0.0.1');
    api = notesClient(started.port);
  };

  const call = async (values: Record<string, string> = {}) => (await api.unary({}, withMetadata(values)).done).status.code;
  const get = async (headers: Record<string, string> = {}) => {
    const response = await fetch(`${await started!.app.getUrl()}/notes`, { headers });
    await response.text();
    return response.status;
  };

  beforeEach(() => {
    ran.length = 0;
    logged.length = 0;
  });

  afterEach(async () => {
    api.close();
    await started?.app.close();
    started = undefined;
  });

  it('should answer RESOURCE_EXHAUSTED with the seconds to wait over the limit, and run nothing', async () => {
    await start();
    expect([await call(), await call()]).toStrictEqual([OK, OK]);

    const { status, messages } = await api.unary({}, withMetadata({ 'x-correlation-id': 'limit-1' })).done;

    expect([status.code, status.details, messages]).toStrictEqual([RESOURCE_EXHAUSTED, 'Too many requests', []]);
    expect(statusDetails(status.metadata)?.reason).toBe('TOO_MANY_REQUESTS');
    expect(status.metadata.get('x-correlation-id')).toStrictEqual(['limit-1']);
    const [seconds] = status.metadata.get('retry-after');
    expect(Number(seconds)).toBeGreaterThan(50);
    expect(Number(seconds)).toBeLessThanOrEqual(60);
    expect(ran).toStrictEqual(['unary', 'unary']);
    expect(logged).toStrictEqual([]);
  });

  it('should have one count for HTTP and gRPC', async () => {
    await start();
    expect([await get(), await call(), await get(), await call()]).toStrictEqual([200, OK, 429, RESOURCE_EXHAUSTED]);
  });

  it('should count a stream once, when it opens', async () => {
    await start();
    const stream = api.bidi();
    for (const label of ['a', 'b', 'c']) stream.call.write({ label });
    stream.call.end();
    const { status, messages } = await stream.done;

    expect([status.code, messages.length]).toStrictEqual([OK, 3]);
    expect(await call()).toBe(OK);
    expect((await api.bidi().done).status.code).toBe(RESOURCE_EXHAUSTED);
  });

  it('should refuse a call before it reads its message', async () => {
    await start({ limit: 1 });
    await call();
    // Over the 4 MB that grpc-js accepts: reading it would fail with other details.
    const { status } = await api.unary({ label: 'x'.repeat(5_000_000) }).done;
    expect([status.code, status.details]).toStrictEqual([RESOURCE_EXHAUSTED, 'Too many requests']);
  });

  it('should follow @RateLimit and @SkipRateLimit', async () => {
    await start();
    const streamed = async () => (await api.serverStream().done).status.code;

    expect([await streamed(), await streamed()]).toStrictEqual([OK, RESOURCE_EXHAUSTED]);
    for (let i = 0; i < 3; i += 1) expect((await api.open().done).status.code).toBe(OK);
    // Neither added to the general count.
    expect([await call(), await call(), await call()]).toStrictEqual([OK, OK, RESOURCE_EXHAUSTED]);
  });

  // grpc-js names each method in camelCase too, and NestJS accepts it.
  it('should follow the decorators of a method named in camelCase', async () => {
    @Controller()
    class CamelController {
      @RateLimit({ limit: 1, windowMs: 60_000 })
      @GrpcMethod('Notes', 'unary')
      one(note: INote): ISeen {
        return seen(note);
      }

      @SkipRateLimit()
      @GrpcMethod('Notes', 'open')
      two(note: INote): ISeen {
        return seen(note);
      }
    }
    await start({}, CamelController);

    expect([await call(), await call()]).toStrictEqual([OK, RESOURCE_EXHAUSTED]);
    for (let i = 0; i < 3; i += 1) expect((await api.open().done).status.code).toBe(OK);
  });

  it('should never limit nor count the health and the reflection', async () => {
    await start();
    const { protoPath } = await import('grpc-health-check');
    const health = clientOf(protoPath, 'grpc.health.v1.Health', started!.port);
    const check = () =>
      new Promise((resolve) => health['Check']!({}, (error: { code: number } | null, response: unknown) => resolve(error?.code ?? response)));
    for (let i = 0; i < 4; i += 1) expect(await check()).toStrictEqual({ status: 'SERVING' });
    expect([await call(), await call(), await call()]).toStrictEqual([OK, OK, RESOURCE_EXHAUSTED]);
    expect(await check()).toStrictEqual({ status: 'SERVING' });
    health.close();
  });

  it('should count by the key of the application, one for HTTP and gRPC, that never gets a cookie of gRPC', async () => {
    const keys = vi.fn(({ headers }: Parameters<NonNullable<IRateLimitOptions['key']>>[0]) => headers['x-client'] as string | undefined);
    await start({ limit: 1, key: keys });

    expect([await call({ 'x-client': 'a', cookie: 'sid=1' }), await get({ 'x-client': 'a' })]).toStrictEqual([OK, 429]);
    expect([await call({ 'x-client': 'b' }), await call({ 'x-client': 'b' })]).toStrictEqual([OK, RESOURCE_EXHAUSTED]);
    expect(keys.mock.calls[0]?.[0]).toMatchObject({ ip: expect.stringContaining('127.0.0.1') as string });
    expect(keys.mock.calls[0]?.[0].headers).not.toHaveProperty('cookie');
  });

  it('should refuse an address with too many invalid credentials over both, before it checks the next one', async () => {
    const key = vi.fn(({ headers }: Parameters<NonNullable<IRateLimitOptions['key']>>[0]) => {
      if (headers.authorization !== 'Bearer good') throw new UnauthenticatedException();
      return 'ana';
    });
    await start({ key });

    expect([await get(), await call()]).toStrictEqual([200, OK]);
    expect(await call({ authorization: 'Bearer good' })).toBe(RESOURCE_EXHAUSTED);
    expect(key).toHaveBeenCalledTimes(2);
  });

  it('should hide and log the error of a key function that fails, and run nothing', async () => {
    await start({ key: () => Promise.reject(new Error('The database is down')) });

    const { status } = await api.unary().done;

    expect([status.code, status.details.includes('database')]).toStrictEqual([GrpcStatus.INTERNAL, false]);
    expect(logged).toMatchObject([{ message: 'gRPC call failed', fields: { method: '/notes.v1.Notes/Unary' } }]);
    expect(ran).toStrictEqual([]);
  });

  it('should answer an error of the key function whose message cannot be encoded', async () => {
    await start({
      key: () => {
        throw new BadRequestException(`Unknown tenant ${'😀'.slice(0, 1)}`);
      },
    });

    const { status } = await api.unary({}, new Metadata(), { deadline: Date.now() + 1_000 }).done;

    expect([status.code, status.details]).toStrictEqual([GrpcStatus.INVALID_ARGUMENT, 'Unknown tenant \ufffd']);
  });

  it('should open up to 100 streams in a connection, and the next one when one ends', async () => {
    await start({ limit: 1_000 });
    const streams = Array.from({ length: 101 }, () => api.raw());
    await vi.waitFor(() => expect(ran).toHaveLength(100));
    // Time for one more to arrive.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(ran).toHaveLength(100);

    streams[0]!.call.end();

    await vi.waitFor(() => expect(ran).toHaveLength(101));
  });
});

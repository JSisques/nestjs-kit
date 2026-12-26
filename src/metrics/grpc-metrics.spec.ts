import 'reflect-metadata';

import { Metadata, makeGenericClientConstructor, credentials, status as GrpcStatus, type ServerDuplexStream } from '@grpc/grpc-js';
import { Controller, ForbiddenException, Module, type INestApplication } from '@nestjs/common';
import { GrpcMethod, GrpcStreamCall, GrpcStreamMethod } from '@nestjs/microservices';
import { NEVER, startWith, type Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ContextModule } from '../context/index.js';
import { adapters, create, LoggerModule, notesClient, type INote, type ISeen, type IStarted } from '../grpc/testing.fixture.js';
import { RateLimitModule } from '../rate-limit/index.js';
import { MetricsModule } from './index.js';

@Controller()
class NotesController {
  @GrpcMethod('Notes')
  async unary({ kind }: INote): Promise<ISeen> {
    if (kind === 'forbidden') throw new ForbiddenException('Not the order of ana');
    if (kind === 'crash') throw new Error('ana broke it');
    if (kind === 'slow') await new Promise((resolve) => setTimeout(resolve, 60));
    return { label: 'ana' };
  }

  @GrpcMethod('Notes')
  serverStream(): Observable<ISeen> {
    return NEVER.pipe(startWith({ label: 'ana' }));
  }

  @GrpcStreamMethod('Notes')
  clientStream(): Promise<ISeen> {
    return new Promise(() => {});
  }

  @GrpcStreamCall('Notes')
  raw(call: ServerDuplexStream<INote, ISeen>): void {
    call.resume();
    call.on('end', () => call.end());
  }
}

/** The count of each method and status, as Prometheus reads them. */
const counts = async (app: INestApplication): Promise<Record<string, number>> => {
  const text = await (await fetch(`${await app.getUrl()}/metrics`)).text();
  return Object.fromEntries(
    [...text.matchAll(/^rpc_server_call_duration_count\{(.*)\} (\d+)/gm)].map(([, labels = '', count]) => [labels, Number(count)]),
  );
};
const labels = (method: string, status: string) => `rpc_system_name="grpc",rpc_method="notes.v1.Notes/${method}",rpc_status_code="${status}"`;

describe.each(adapters)('MetricsModule with connectGrpc on %s', (_name, adapter) => {
  let started: IStarted;
  let api: ReturnType<typeof notesClient>;

  const start = async (imports: NonNullable<Parameters<typeof Module>[0]['imports']> = []) => {
    @Module({ imports: [ContextModule, LoggerModule, MetricsModule.forRoot({ allowAnonymous: true, process: false }), ...imports], controllers: [NotesController] })
    class AppModule {}
    started = await create(AppModule, { adapter });
    await started.app.startAllMicroservices();
    await started.app.listen(0, '127.0.0.1');
    api = notesClient(started.port);
  };

  afterEach(async () => {
    api.close();
    await started.app.close();
  });

  it('should count the calls by method and final status, and nothing of who calls or what they say', async () => {
    await start();
    const metadata = new Metadata();
    for (const [key, value] of Object.entries({ authorization: 'Bearer secret', 'x-user-id': 'ana', 'x-correlation-id': 'c-1' })) metadata.set(key, value);
    await api.unary({ label: 'ana' }, metadata).done;
    await api.unary({ label: 'ana' }, metadata).done;
    await api.unary({ kind: 'forbidden' }, metadata).done;
    await api.unary({ kind: 'crash' }, metadata).done;
    // In the proto, without a handler.
    await api.bidi().done;
    const raw = api.raw();
    raw.call.end();
    await raw.done;

    expect(await counts(started.app)).toStrictEqual({
      [labels('Unary', 'OK')]: 2,
      [labels('Unary', 'PERMISSION_DENIED')]: 1,
      [labels('Unary', 'INTERNAL')]: 1,
      [labels('Bidi', 'UNIMPLEMENTED')]: 1,
      [labels('Raw', 'OK')]: 1,
    });
  });

  it('should not add a label for a method that does not exist', async () => {
    await start();
    const client = new (makeGenericClientConstructor({}, 'Any'))(`127.0.0.1:${started.port}`, credentials.createInsecure());
    const call = (path: string) =>
      new Promise((resolve) =>
        client.makeUnaryRequest(path, () => Buffer.alloc(0), () => null, {}, (error: { code: number } | null) => resolve(error?.code)),
      );
    expect([await call('/notes.v1.Notes/Guess1'), await call('/other.Service/Guess2')]).toStrictEqual([GrpcStatus.UNIMPLEMENTED, GrpcStatus.UNIMPLEMENTED]);
    client.close();
    await api.unary().done;

    expect(await counts(started.app)).toStrictEqual({ [labels('Unary', 'OK')]: 1 });
  });

  it('should record once a stream that the client cancels, and a call whose deadline passes', async () => {
    await start();
    const stream = api.serverStream();
    await vi.waitFor(() => expect(stream.outcome.messages).toHaveLength(1));
    stream.call.cancel();
    await api.unary({ kind: 'slow' }, new Metadata(), { deadline: Date.now() + 20 }).done;

    await vi.waitFor(async () => {
      const all = await counts(started.app);
      expect(all[labels('ServerStream', 'CANCELLED')]).toBe(1);
      // The client cancels at its deadline too, and either can be first.
      expect((all[labels('Unary', 'DEADLINE_EXCEEDED')] ?? 0) + (all[labels('Unary', 'CANCELLED')] ?? 0)).toBe(1);
      expect(Object.values(all)).toStrictEqual([1, 1]);
    });
  });

  it('should record the duration in seconds', async () => {
    await start();
    await api.unary({ kind: 'slow' }).done;

    const text = await (await fetch(`${await started.app.getUrl()}/metrics`)).text();
    const seconds = Number(/^rpc_server_call_duration_sum\{.*\} (\S+)/m.exec(text)?.[1]);
    expect(seconds).toBeGreaterThan(0.05);
    expect(seconds).toBeLessThan(5);
  });

  it('should record a call over the rate limit', async () => {
    await start([RateLimitModule.forRoot({ limit: 1, windowMs: 60_000, key: () => 'one' })]);
    await api.unary().done;
    await api.unary().done;

    const { app } = started;
    const response = await fetch(`${await app.getUrl()}/metrics`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(`${labels('Unary', 'RESOURCE_EXHAUSTED')}} 1`);
  });
});

import 'reflect-metadata';

import { once } from 'node:events';
import { createRequire } from 'node:module';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

import { Metadata, status as GrpcStatus, type CallOptions, type ClientDuplexStream, type ClientReadableStream, type ServerDuplexStream } from '@grpc/grpc-js';
import { currentHandledMessage } from '@jsisques/ddd-kit/application';
import { Controller, Module, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { GrpcMethod, GrpcStreamCall, GrpcStreamMethod } from '@nestjs/microservices';
import { protoPath as healthProto } from 'grpc-health-check';
import { count, map, NEVER, of, startWith, take, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContextModule, setPrincipal } from '../context/index.js';
import type { RequestMessage } from '../context/request-message.js';
import { HealthModule } from '../health/index.js';
import { adapters, clientOf, create, deferred, logged, LoggerModule, notesClient, seen, type INote, type ISeen, type IStarted } from './testing.fixture.js';

const { OK, CANCELLED, DEADLINE_EXCEEDED, RESOURCE_EXHAUSTED } = GrpcStatus;

/** The handlers that ran. */
const ran: string[] = [];
/** Holds the calls in the guard, which leaves them here. */
let gate: Promise<void> | undefined;
const guarded: { cancelled: boolean }[] = [];

@Controller()
class NotesController {
  @GrpcMethod('Notes')
  unary(note: INote): ISeen {
    return seen(note);
  }

  /** Open until the client leaves, unless its note says `end`. */
  @GrpcMethod('Notes')
  serverStream(note: INote): Observable<ISeen> {
    ran.push('serverStream');
    return note.kind === 'end' ? of(seen(note)) : NEVER.pipe(startWith(seen(note)));
  }

  @GrpcStreamMethod('Notes')
  clientStream(notes: Observable<INote>): Observable<ISeen> {
    ran.push('clientStream');
    return notes.pipe(count(), map((index) => seen({}, index)), take(1));
  }

  @GrpcStreamMethod('Notes')
  bidi(notes: Observable<INote>): Observable<ISeen> {
    ran.push('bidi');
    return notes.pipe(map((note) => seen(note)));
  }

  @GrpcStreamCall('Notes')
  raw(call: ServerDuplexStream<INote, ISeen>): void {
    ran.push('raw');
    call.on('data', (note: INote) => call.write(seen(note)));
    call.on('end', () => call.end());
  }
}

/** Authenticates as `/auth` does: the user and tenant of `x-user`, or nobody. */
class UserGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    guarded.push(context.getArgs<{ cancelled: boolean }[]>().at(-1)!);
    await gate;
    const user = (currentHandledMessage() as RequestMessage).headers['x-user'] as string | undefined;
    const [userId, tenantId] = user?.split('@') ?? [];
    if (userId && tenantId) setPrincipal({ userId, tenantId });
    return true;
  }
}

@Module({
  imports: [ContextModule, LoggerModule, HealthModule.forRoot()],
  controllers: [NotesController],
  providers: [{ provide: APP_GUARD, useClass: UserGuard }],
})
class AppModule {}

const reflectionProto = createRequire(import.meta.url)
  .resolve('@grpc/reflection')
  .replace(/src[\\/]index\.js$/, 'proto/grpc/reflection/v1/reflection.proto');

type Api = ReturnType<typeof notesClient>;

const as = (user: string): Metadata => {
  const metadata = new Metadata();
  metadata.set('x-user', user);
  return metadata;
};

/** Every kind of method that answers with a stream. */
const kinds = {
  serverStream: (api: Api, metadata?: Metadata, options?: CallOptions) => api.serverStream({}, metadata, options),
  bidi: (api: Api, metadata?: Metadata, options?: CallOptions) => api.bidi(metadata, options),
  raw: (api: Api, metadata?: Metadata) => api.raw(metadata),
};

describe.each(adapters)('connectGrpc with maxStreams on %s', (_name, adapter) => {
  let started: IStarted;
  let clients: { close(): void }[];

  /** A client with a connection of its own. */
  const connection = (port = started.port): Api => {
    const api = notesClient(port);
    clients.push(api);
    return api;
  };

  const start = async (maxStreams: number) => {
    // The streams of a test that fails must not hold its end.
    started = await create(AppModule, { adapter, options: { maxStreams, reflection: true, gracePeriod: 0 } });
    await started.app.startAllMicroservices();
  };

  /** Opens one, and waits until its handler runs. */
  const open = async <T>(stream: () => T): Promise<T> => {
    const before = ran.length;
    const opened = stream();
    await vi.waitFor(() => expect(ran).toHaveLength(before + 1));
    return opened;
  };

  beforeEach(() => {
    ran.length = 0;
    gate = undefined;
    guarded.length = 0;
    logged.length = 0;
    clients = [];
  });

  afterEach(async () => {
    for (const client of clients) client.close();
    await started.app.close();
  });

  it.each(Object.entries(kinds))('should refuse a %s over the limit before its handler, and go on with the open ones', async (_kind, stream) => {
    await start(2);
    const api = connection();
    const first = await open(() => api.bidi());
    await open(() => api.bidi());

    const { status, messages } = await stream(api).done;

    expect([status.code, status.details, messages]).toStrictEqual([RESOURCE_EXHAUSTED, 'Too many streams', []]);
    expect(ran).toStrictEqual(['bidi', 'bidi']);
    // Something expected, not a failure of the application.
    expect(logged).toStrictEqual([]);
    first.call.write({ label: 'still open' });
    first.call.end();
    const ended = await first.done;
    expect([ended.status.code, ended.messages.map(({ label }) => label)]).toStrictEqual([OK, ['still open']]);
  });

  it('should free the place when the stream ends', async () => {
    await start(1);
    const api = connection();

    for (let i = 0; i < 20; i += 1) {
      const { status } = await api.serverStream({ kind: 'end' }).done;
      expect(status.code).toBe(OK);
    }
  });

  it.each(Object.entries(kinds))('should free the place of a %s that the client cancels', async (_kind, stream) => {
    await start(1);
    const api = connection();
    const first = await open(() => stream(api));
    expect((await stream(api).done).status.code).toBe(RESOURCE_EXHAUSTED);

    first.call.cancel();

    expect((await first.done).status.code).toBe(CANCELLED);
    await vi.waitFor(async () => expect((await api.serverStream({ kind: 'end' }).done).status.code).toBe(OK));
  });

  it.each([
    ['serverStream', kinds.serverStream],
    ['bidi', kinds.bidi],
  ])('should free the place of a %s whose deadline passes', async (_kind, stream) => {
    await start(1);
    const api = connection();
    const first = await open(() => stream(api, new Metadata(), { deadline: Date.now() + 300 }));
    expect((await stream(api).done).status.code).toBe(RESOURCE_EXHAUSTED);

    expect((await first.done).status.code).toBe(DEADLINE_EXCEEDED);
    await vi.waitFor(async () => expect((await api.serverStream({ kind: 'end' }).done).status.code).toBe(OK));
  });

  it.each(Object.entries(kinds))('should not hold a place for a %s that the client cancels while a guard runs', async (_kind, stream) => {
    await start(1);
    const api = connection();
    const { promise, resolve } = deferred();
    gate = promise;
    const { call } = stream(api);
    await vi.waitFor(() => expect(guarded).toHaveLength(1));
    call.cancel();
    await vi.waitFor(() => expect(guarded[0]!.cancelled).toBe(true));

    resolve();
    // Time for the cancelled call to leave the guard.
    await new Promise((done) => setTimeout(done, 50));

    expect((await api.serverStream({ kind: 'end' }).done).status.code).toBe(OK);
    expect(ran).toStrictEqual(['serverStream']);
  });

  it('should free the place when the connection is lost', async () => {
    await start(1);
    const sockets: Socket[] = [];
    const proxy = createServer((socket) => {
      const target = connect(started.port, '127.0.0.1');
      sockets.push(socket, target);
      for (const one of [socket, target]) one.on('error', () => {});
      socket.pipe(target).pipe(socket);
    }).listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    await open(() => connection((proxy.address() as AddressInfo).port).bidi());
    const api = connection();
    expect((await api.bidi().done).status.code).toBe(RESOURCE_EXHAUSTED);

    proxy.close();
    for (const socket of sockets) socket.destroy();

    await vi.waitFor(async () => expect((await api.serverStream({ kind: 'end' }).done).status.code).toBe(OK));
  });

  it('should count by user and tenant, or by IP address without a user, over all of their connections', async () => {
    await start(1);
    const clientsOfEach = [as('ana@acme'), as('ana@other'), as('leo@acme'), new Metadata()];

    for (const metadata of clientsOfEach) await open(() => connection().bidi(metadata));

    for (const metadata of clientsOfEach) expect((await connection().bidi(metadata).done).status.code).toBe(RESOURCE_EXHAUSTED);
    expect(ran).toHaveLength(clientsOfEach.length);
  });

  it('should not count the calls with one answer, the health nor the reflection', async () => {
    await start(1);
    const api = connection();
    const health = clientOf(healthProto, 'grpc.health.v1.Health', started.port);
    const reflection = clientOf(reflectionProto, 'grpc.reflection.v1.ServerReflection', started.port);
    clients.push(health, reflection);
    const others: { cancel(): void }[] = [];
    const openOthers = async () => {
      const watched = health['Watch']!({}) as ClientReadableStream<object>;
      const listed = reflection['ServerReflectionInfo']!() as ClientDuplexStream<object, object>;
      for (const call of [watched, listed]) call.on('error', () => {});
      others.push(watched, listed);
      listed.write({ listServices: '' });
      expect((await Promise.all([once(watched, 'data'), once(listed, 'data')])).flat()).toMatchObject([{ status: 'SERVING' }, { listServicesResponse: {} }]);
    };
    const upload = await open(() => api.clientStream());
    await openOthers();

    // They hold no place, and need none once it is taken.
    await open(() => api.bidi());

    expect((await api.unary().done).status.code).toBe(OK);
    upload.call.write({});
    upload.call.end();
    expect((await upload.done).status.code).toBe(OK);
    await open(() => api.clientStream());
    await openOthers();
    for (const call of others) call.cancel();
  });
});

it.each([0, -1, 1.5, Number.NaN, '5' as unknown as number])('should reject a maxStreams of %s', async (maxStreams) => {
  await expect(create(AppModule, { options: { maxStreams } })).rejects.toThrow(new TypeError('connectGrpc: maxStreams must be an integer > 0'));
});

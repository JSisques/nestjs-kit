import 'reflect-metadata';

import { createRequire } from 'node:module';

import { credentials, makeGenericClientConstructor, Metadata, status as GrpcStatus, type ClientDuplexStream, type ClientReadableStream, type ServiceError } from '@grpc/grpc-js';
import type { IHealthIndicator } from '@jsisques/ddd-kit/application';
import type { IAuthenticator } from '@jsisques/ddd-kit/transport';
import { Controller, Get, Module, type OnApplicationBootstrap, type OnModuleDestroy, type OnModuleInit, type Provider } from '@nestjs/common';
import { GrpcMethod, GrpcStreamMethod } from '@nestjs/microservices';
import { protoPath as healthProto } from 'grpc-health-check';
import { Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthModule } from '../auth/index.js';
import { ContextModule } from '../context/index.js';
import { HealthIndicator, HealthModule } from '../health/index.js';
import { connectGrpc } from './index.js';
import {
  adapters,
  clientOf,
  create,
  deferred,
  freePort,
  isOpen,
  LoggerModule,
  notesClient,
  protoPath,
  seen,
  watch,
  type INote,
  type ISeen,
  type IStarted,
} from './testing.fixture.js';

const ran: string[] = [];
let gate = deferred();
let up = true;
let checks = 0;

@HealthIndicator()
class DatabaseIndicator implements IHealthIndicator {
  readonly name = 'database';
  check() {
    checks++;
    return Promise.resolve({ status: up ? ('healthy' as const) : ('unhealthy' as const) });
  }
}

/** A resource that the calls use. */
class Database implements OnModuleDestroy {
  onModuleDestroy() {
    ran.push('destroyed');
  }
}

/** Says one thing and stays open until it is torn down, or until `gate` opens. */
const open = (note: INote) =>
  new Observable<ISeen>((subscriber) => {
    subscriber.next(seen(note));
    if (note.kind === 'wait') {
      void gate.promise.then(() => {
        ran.push('handled stream');
        subscriber.next(seen(note, 1));
        subscriber.complete();
      });
    }
    return () => void ran.push(`stopped ${note.label}`);
  });

@Controller()
class NotesController {
  @GrpcMethod('Notes', 'Unary')
  async unary(note: INote): Promise<ISeen> {
    ran.push('unary');
    if (note.kind === 'wait') {
      await gate.promise;
      ran.push('handled unary');
    }
    return seen(note);
  }

  @GrpcMethod('Notes', 'ServerStream')
  serverStream(note: INote): Observable<ISeen> {
    return open(note);
  }

  @GrpcStreamMethod('Notes', 'Bidi')
  bidi(notes: Observable<INote>): Observable<ISeen> {
    return new Observable((subscriber) => {
      const requests = notes.subscribe((note) => subscriber.next(seen(note)));
      return () => {
        requests.unsubscribe();
        ran.push('stopped bidi');
      };
    });
  }
}

@Controller('rest')
class RestController {
  @Get()
  list() {
    return ['note'];
  }
}

const appModule = ({ imports = [HealthModule.forRoot()], providers = [] }: { imports?: object[]; providers?: Provider[] } = {}) => {
  @Module({
    imports: [LoggerModule, ContextModule, ...(imports as never[])],
    providers: [DatabaseIndicator, Database, ...providers],
    controllers: [NotesController, RestController],
  })
  class AppModule {}
  return AppModule;
};

interface IHealthAnswer {
  status?: string;
  statuses?: Record<string, { status: string }>;
}

describe.each(adapters)('connectGrpc on %s', (_name, adapter) => {
  let started: IStarted | undefined;
  let api: ReturnType<typeof notesClient>;
  const others: ReturnType<typeof clientOf>[] = [];

  const start = async (module: object = appModule(), options: Parameters<typeof create>[1] = {}) => {
    started = await create(module, { adapter, ...options });
    await started.app.startAllMicroservices();
    await started.app.listen(0, '127.0.0.1');
    api = notesClient(started.port);
    return started;
  };

  const health = () => {
    const client = clientOf(healthProto, 'grpc.health.v1.Health', started!.port);
    others.push(client);
    const ask = (method: 'check' | 'list', request: object) =>
      new Promise<{ code: GrpcStatus; answer: IHealthAnswer | undefined }>((resolve) =>
        client[method]!(request, (error: ServiceError | null, answer?: IHealthAnswer) =>
          resolve({ code: error?.code ?? GrpcStatus.OK, answer }),
        ),
      );
    return {
      check: (service = '') => ask('check', { service }),
      list: () => ask('list', {}),
      watch: (service = '') => watch(client['watch']!({ service }) as ClientReadableStream<IHealthAnswer>),
    };
  };
  const statuses = ({ messages }: { messages: unknown[] }) => messages.map((message) => (message as IHealthAnswer).status);

  beforeEach(() => {
    ran.length = 0;
    gate = deferred();
    up = true;
    checks = 0;
  });

  afterEach(async () => {
    gate.resolve();
    api?.close();
    for (const client of others.splice(0)) client.close();
    await started?.app.close();
    started = undefined;
    vi.useRealTimers();
  });

  describe('health', () => {
    it.each(['', 'notes.v1.Notes'])('should answer Check of "%s" from the readiness of HealthModule', async (service) => {
      await start();

      expect(await health().check(service)).toStrictEqual({ code: GrpcStatus.OK, answer: { status: 'SERVING' } });
      up = false;
      expect(await health().check(service)).toStrictEqual({ code: GrpcStatus.OK, answer: { status: 'NOT_SERVING' } });
    });

    it('should answer NOT_FOUND to Check of a service that it does not know', async () => {
      await start();

      expect(await health().check('notes.v1.Other')).toStrictEqual({ code: GrpcStatus.NOT_FOUND, answer: undefined });
    });

    it('should list every service with the health of the application', async () => {
      await start();
      up = false;

      const { answer } = await health().list();

      expect(answer?.statuses).toStrictEqual({ '': { status: 'NOT_SERVING' }, 'notes.v1.Notes': { status: 'NOT_SERVING' } });
    });

    it('should tell the watchers the changes only, with one check for all of them', async () => {
      await start();
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      const client = health();
      const calls = [client.watch(), client.watch('notes.v1.Notes'), client.watch('notes.v1.Other')];
      const told = () => calls.map(({ outcome }) => statuses(outcome));
      await vi.waitFor(() => expect(told()).toStrictEqual([['SERVING'], ['SERVING'], ['SERVICE_UNKNOWN']]));

      const before = checks;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(checks).toBe(before + 1);
      up = false;
      await vi.advanceTimersByTimeAsync(5_000);

      await vi.waitFor(() =>
        expect(told()).toStrictEqual([['SERVING', 'NOT_SERVING'], ['SERVING', 'NOT_SERVING'], ['SERVICE_UNKNOWN']]),
      );
      // grpc-js has timers of its own.
      const timers = vi.getTimerCount();
      for (const { call } of calls) call.cancel();
      // Nothing polls once nobody watches.
      await vi.waitFor(() => expect(vi.getTimerCount()).toBe(timers - 1));
    });

    it('should tell the watchers NOT_SERVING and end their calls when the application closes', async () => {
      const { app } = await start();
      const watched = health().watch();
      await vi.waitFor(() => expect(statuses(watched.outcome)).toStrictEqual(['SERVING']));

      await app.close();
      const outcome = await watched.done;

      expect([outcome.status.code, statuses(outcome)]).toStrictEqual([GrpcStatus.OK, ['SERVING', 'NOT_SERVING']]);
    });

    it('should end a call that starts to watch while the application closes', async () => {
      const { app } = await start(appModule(), { options: { gracePeriod: 3_000 } });
      const client = clientOf(healthProto, 'grpc.health.v1.Health', started!.port);
      others.push(client);
      const unary = api.unary({ kind: 'wait' });
      await vi.waitFor(() => expect(ran).toContain('unary'));
      // The headers of the call arrive before the close, and its request after.
      const late = new (makeGenericClientConstructor({}, 'raw'))(`127.0.0.1:${started!.port}`, credentials.createInsecure());
      others.push(late as never);
      const watched = watch(late.makeBidiStreamRequest('/grpc.health.v1.Health/Watch', (value: Buffer) => value, (value: Buffer) => value, new Metadata()));
      await new Promise((resolve) => late.waitForReady(Date.now() + 1_000, resolve));
      await new Promise((resolve) => setTimeout(resolve, 50));

      const closed = app.close();
      await vi.waitFor(async () => expect(await isOpen(started!.port)).toBe(false));
      watched.call.write(Buffer.alloc(0));
      watched.call.end();
      const { status } = await watched.done;
      gate.resolve();
      await Promise.all([closed, unary.done]);

      expect(status.code).toBe(GrpcStatus.OK);
    });

    it('should not ask for credentials', async () => {
      const AUTH = Symbol('AUTH');
      const authenticator: IAuthenticator = { authenticate: () => Promise.resolve({ userId: 'user-1', tenantId: null }) };
      @Module({ providers: [{ provide: AUTH, useValue: authenticator }] })
      class IdentityModule {}
      await start(
        appModule({ imports: [IdentityModule, HealthModule.forRoot(), AuthModule.forRoot({ credentials: { api: { authenticator: AUTH } } })] }),
      );

      expect((await health().check()).answer).toStrictEqual({ status: 'SERVING' });
    });

    it('should have no health service without HealthModule', async () => {
      await start(appModule({ imports: [] }));

      expect((await health().check()).code).toBe(GrpcStatus.UNIMPLEMENTED);
    });
  });

  describe('reflection', () => {
    const reflectionProto = createRequire(import.meta.url)
      .resolve('@grpc/reflection')
      .replace(/src[\\/]index\.js$/, 'proto/grpc/reflection/v1/reflection.proto');

    const services = async () => {
      const client = clientOf(reflectionProto, 'grpc.reflection.v1.ServerReflection', started!.port);
      others.push(client);
      const call = client['ServerReflectionInfo']!() as ClientDuplexStream<object, object>;
      const watched = watch(call);
      call.write({ listServices: '' });
      call.end();
      const { status, messages } = await watched.done;
      const [answer] = messages as unknown as { listServicesResponse?: { service: { name: string }[] } }[];
      return { code: status.code, names: answer?.listServicesResponse?.service.map(({ name }) => name) };
    };

    it('should answer reflection when it is on', async () => {
      await start(appModule(), { options: { reflection: true } });

      expect(await services()).toStrictEqual({ code: GrpcStatus.OK, names: ['notes.v1.Notes'] });
    });

    it('should not answer reflection by default', async () => {
      await start();

      expect(await services()).toStrictEqual({ code: GrpcStatus.UNIMPLEMENTED, names: undefined });
    });
  });

  describe('cancellation', () => {
    const streams = {
      'a server stream': () => ({ ...api.serverStream({ label: 'server' }), stopped: 'stopped server' }),
      'a bidirectional stream': () => {
        const watched = api.bidi();
        watched.call.write({ label: 'a' });
        return { ...watched, stopped: 'stopped bidi' };
      },
    };

    it.each(Object.entries(streams))('should stop the handler of %s that the client cancels', async (_kind, stream) => {
      await start();
      const { call, outcome, stopped } = stream();
      await vi.waitFor(() => expect(outcome.messages).toHaveLength(1));
      expect(ran).toStrictEqual([]);

      call.cancel();

      await vi.waitFor(() => expect(ran).toStrictEqual([stopped]));
    });

    it('should stop the handler of a server stream whose deadline passes', async () => {
      await start();

      const { status } = await api.serverStream({ label: 'server' }, new Metadata(), { deadline: Date.now() + 200 }).done;

      expect(status.code).toBe(GrpcStatus.DEADLINE_EXCEEDED);
      await vi.waitFor(() => expect(ran).toStrictEqual(['stopped server']));
    });

    it('should stop the handler of a bidirectional stream whose deadline passes', async () => {
      await start();

      const { status } = await api.bidi(new Metadata(), { deadline: Date.now() + 200 }).done;

      expect(status.code).toBe(GrpcStatus.DEADLINE_EXCEEDED);
      await vi.waitFor(() => expect(ran).toStrictEqual(['stopped bidi']));
    });
  });

  describe('shutdown', () => {
    it('should finish the calls in progress before the modules are destroyed', async () => {
      const { app, port } = await start();
      const url = await app.getUrl();
      const unary = api.unary({ kind: 'wait' });
      const stream = api.serverStream({ label: 'server', kind: 'wait' });
      await vi.waitFor(() => expect([ran.includes('unary'), stream.outcome.messages.length]).toStrictEqual([true, 1]));

      const closed = app.close();
      await vi.waitFor(async () => expect(await isOpen(port)).toBe(false));
      expect(ran).toStrictEqual(['unary']);
      gate.resolve();
      const [first, second] = await Promise.all([unary.done, stream.done, closed]);

      expect([first.status.code, first.messages.length]).toStrictEqual([GrpcStatus.OK, 1]);
      expect([second.status.code, second.messages.length]).toStrictEqual([GrpcStatus.OK, 2]);
      expect(ran.slice(1, 3).sort()).toStrictEqual(['handled stream', 'handled unary']);
      expect(ran.at(-1)).toBe('destroyed');
      await expect(fetch(`${url}/rest`)).rejects.toThrow();
    });

    it('should cut a call that never ends after gracePeriod', async () => {
      const { app, port } = await start(appModule(), { options: { gracePeriod: 200 } });
      const stream = api.serverStream({ label: 'server' });
      await vi.waitFor(() => expect(stream.outcome.messages).toHaveLength(1));

      const before = Date.now();
      await app.close();
      const { status } = await stream.done;

      expect(Date.now() - before).toBeGreaterThanOrEqual(190);
      expect(status.code).not.toBe(GrpcStatus.OK);
      expect(ran).toStrictEqual(['stopped server', 'destroyed']);
      expect(await isOpen(port)).toBe(false);
    });

    it('should close an application without HealthModule', async () => {
      const { app, port } = await start(appModule({ imports: [] }));

      await app.close();

      expect(await isOpen(port)).toBe(false);
    });
  });

  describe('startup', () => {
    it('should open the port once the modules have started', async () => {
      const bootstrap = deferred();
      const entered = deferred();
      class Slow implements OnModuleInit, OnApplicationBootstrap {
        onModuleInit() {
          ran.push('init');
        }
        async onApplicationBootstrap() {
          entered.resolve();
          await bootstrap.promise;
          ran.push('bootstrap');
        }
      }
      started = await create(appModule({ providers: [Slow] }), { adapter });
      const { app, port } = started;

      const starting = app.startAllMicroservices();
      await entered.promise;
      expect(await isOpen(port)).toBe(false);
      bootstrap.resolve();
      await starting;
      api = notesClient(port);
      await api.unary({}).done;
      await app.listen(0, '127.0.0.1');

      expect(ran).toStrictEqual(['init', 'bootstrap', 'unary']);
    });

    it('should start the modules once with two ports', async () => {
      class Hook implements OnModuleInit {
        onModuleInit() {
          ran.push('init');
        }
      }
      const second = await freePort();
      await start(appModule({ providers: [Hook] }), {
        configure: (app) => void connectGrpc(app, { url: `127.0.0.1:${second}`, package: 'notes.v1', protoPath }),
      });

      expect(ran).toStrictEqual(['init']);
      expect([await isOpen(started!.port), await isOpen(second)]).toStrictEqual([true, true]);
    });

    it('should not open the port of an application that was closed while it started', async () => {
      const entered = deferred();
      const init = deferred();
      class Slow implements OnModuleInit {
        async onModuleInit() {
          entered.resolve();
          await init.promise;
        }
      }
      started = await create(appModule({ providers: [Slow] }), { adapter, abortOnError: false });
      const { app, port } = started;

      const starting = app.startAllMicroservices().catch((error: unknown) => error);
      await entered.promise;
      await app.close();
      init.resolve();

      expect(await starting).toBeInstanceOf(Error);
      expect(await isOpen(port)).toBe(false);
    });

    it('should not end the process for a module of the kit that is not imported', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`exit ${code}`);
      });
      class Broken {
        @GrpcMethod('Notes', 'Unary')
        unary() {
          throw new Error('s3cret host');
        }
      }
      Controller()(Broken);
      @Module({ controllers: [Broken] })
      class Bare {}

      await start(Bare);
      const { status } = await api.unary({}).done;

      expect(exit).not.toHaveBeenCalled();
      expect([status.code, status.details]).toStrictEqual([GrpcStatus.INTERNAL, 'An unexpected error occurred.']);
      expect(log).toHaveBeenCalledTimes(1);
      vi.restoreAllMocks();
    });

    it('should leave the port closed when a module fails to start', async () => {
      class Failing implements OnModuleInit {
        onModuleInit() {
          throw new Error('No database');
        }
      }
      started = await create(appModule({ providers: [Failing] }), { adapter, abortOnError: false });

      await expect(started.app.startAllMicroservices()).rejects.toThrow('No database');

      expect(await isOpen(started.port)).toBe(false);
    });
  });
});

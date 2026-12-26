import 'reflect-metadata';

import type { EventEmitter } from 'node:events';

import { Metadata, status as GrpcStatus, type ServerDuplexStream, type ServerUnaryCall } from '@grpc/grpc-js';
import {
  Command,
  currentExecutionContext,
  Query,
  type ICommandBus,
  type ICommandHandler,
  type IEventBus,
  type IEventHandler,
  type IQueryBus,
  type IQueryHandler,
} from '@jsisques/ddd-kit/application';
import { DomainEvent, DomainException, generateEventMetadata } from '@jsisques/ddd-kit/domain';
import { InvalidRequestException, type IAuthenticator } from '@jsisques/ddd-kit/transport';
import {
  BadRequestException,
  Catch,
  Controller,
  Get,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Scope,
  type ArgumentsHost,
  type CallHandler,
  type CanActivate,
  type ExceptionFilter,
  type ExecutionContext,
  type INestApplication,
  type NestInterceptor,
  type Provider,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, BaseExceptionFilter } from '@nestjs/core';
import { GrpcMethod, GrpcStreamCall, GrpcStreamMethod, Payload, RpcException } from '@nestjs/microservices';
import { concat, from, map, of, throwError, toArray, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthModule, Public } from '../auth/index.js';
import { ContextModule, setPrincipal } from '../context/index.js';
import { COMMAND_BUS, CommandHandler, CqrsModule, EVENT_BUS, EventHandler, QUERY_BUS, QueryHandler } from '../cqrs/index.js';
import { HttpErrorsModule } from '../http/index.js';
import {
  adapters,
  barrier,
  create,
  deferred,
  logged,
  LoggerModule,
  notesClient,
  seen,
  statusDetails,
  withCorrelationId,
  type INote,
  type ISeen,
  type IStarted,
} from './testing.fixture.js';

/** What the handlers and the enhancers did. */
const ran: string[] = [];
/** Where the calls of a test meet, by the index of the message. */
let meet: ((index: number) => Promise<void>) | undefined;
const paused = new Map<string, () => void>();
let held: ServerDuplexStream<INote, ISeen> | undefined;

const correlationId = () => currentExecutionContext()?.correlationId ?? 'none';

class Keep extends Command<string> {}
class Ask extends Query<string> {}
class Noted extends DomainEvent {
  static readonly EVENT_NAME = 'note.noted';
  constructor() {
    super(generateEventMetadata({ occurredAt: new Date(), aggregateId: 'note-1', aggregateType: 'Note', aggregateVersion: 1, correlationId: correlationId() }));
  }
}

@CommandHandler(Keep)
class KeepHandler implements ICommandHandler<Keep> {
  execute() {
    return Promise.resolve(correlationId());
  }
}

@QueryHandler(Ask)
class AskHandler implements IQueryHandler<Ask> {
  execute() {
    return Promise.resolve(correlationId());
  }
}

@EventHandler(Noted)
class NotedHandler implements IEventHandler<Noted> {
  handle() {
    ran.push(`event ${correlationId()}`);
    return Promise.resolve();
  }
}

class OutOfStock extends DomainException {
  constructor() {
    super('OUT_OF_STOCK', 'No pots left');
  }
}

class Undeclared extends DomainException {
  constructor() {
    super('NOT_DECLARED', 's3cret table');
  }
}

const thrown: Record<string, () => unknown> = {
  domain: () => new OutOfStock(),
  undeclared: () => new Undeclared(),
  invalid: () => new InvalidRequestException([{ detail: 'Must be a string', pointer: '#/text' }]),
  notFound: () => new NotFoundException('No such note'),
  list: () => new BadRequestException(['text is empty', 'size is negative']),
  crash: () => new Error('s3cret host'),
  chosen: () => new RpcException({ code: GrpcStatus.ALREADY_EXISTS, message: 'Taken' }),
  internal: () => new RpcException({ code: GrpcStatus.INTERNAL, message: 's3cret host' }),
  textOnly: () => new RpcException('s3cret host'),
  // What a client of grpc-js throws when another service fails.
  downstream: () => new RpcException(Object.assign(new Error('14 UNAVAILABLE: s3cret host'), { code: GrpcStatus.UNAVAILABLE, details: 's3cret host' })),
  empty: () => new RpcException(null as never),
  messages: () => new RpcException({ code: GrpcStatus.INVALID_ARGUMENT, message: ['text is empty', 'size is negative'] }),
};

const fail = (kind: string | undefined) => {
  const make = thrown[kind ?? ''];
  if (make) throw make();
};

const noteSchema = {
  '~standard': {
    version: 1 as const,
    vendor: 'test',
    validate: (value: unknown) =>
      (value as INote).label ? { value: value as INote } : { issues: [{ message: 'Must have a label', path: ['label'] }] },
  },
};

@Controller()
class NotesController {
  constructor(
    @Inject(COMMAND_BUS) private readonly commands: ICommandBus,
    @Inject(QUERY_BUS) private readonly queries: IQueryBus,
    @Inject(EVENT_BUS) private readonly events: IEventBus,
  ) {}

  @GrpcMethod('Notes', 'Unary')
  async unary(note: INote, _metadata: Metadata, call: ServerUnaryCall<INote, ISeen>): Promise<ISeen> {
    ran.push(`unary ${correlationId()}`);
    if (note.kind === 'nothing') return null as never;
    fail(note.kind);
    await meet?.(0);
    if (note.kind === 'metadata') {
      const own = new Metadata();
      own.set('x-own', 'kept');
      call.sendMetadata(own);
    }
    if (note.kind !== 'buses') return seen(note);
    const command = await this.commands.dispatch(new Keep());
    const query = await this.queries.ask(new Ask());
    await this.events.publish([new Noted()]);
    return { ...seen(note), inner: [command, query] };
  }

  @Public()
  @GrpcMethod('Notes', 'Open')
  open(@Payload({ schema: noteSchema }) note: INote): ISeen {
    ran.push('open');
    return seen(note);
  }

  @GrpcMethod('Notes', 'ServerStream')
  serverStream(note: INote): Observable<ISeen> {
    if (note.kind === 'nothing') return of(null as unknown as ISeen);
    if (note.kind) return concat(of(seen(note)), throwError(() => thrown[note.kind!]!()));
    return from(
      (async function* () {
        for (let index = 0; index < (note.count ?? 0); index++) {
          await meet?.(index);
          yield seen(note, index);
        }
      })(),
    );
  }

  @GrpcStreamMethod('Notes', 'ClientStream')
  clientStream(notes: Observable<INote>): Observable<ISeen> {
    return notes.pipe(
      map((note) => {
        ran.push(`got ${note.label} ${correlationId()}`);
        fail(note.kind);
        return correlationId();
      }),
      toArray(),
      map((inner) => ({ ...seen({}), inner })),
    );
  }

  @GrpcStreamMethod('Notes', 'Bidi')
  bidi(notes: Observable<INote>, _metadata: Metadata, call: EventEmitter): Observable<ISeen> {
    const id = correlationId();
    call.once('pause', () => paused.get(id)?.());
    let index = 0;
    return notes.pipe(
      map((note) => {
        ran.push(`got ${note.label} ${correlationId()}`);
        fail(note.kind);
        return { ...seen(note, index++), ...(note.size ? { padding: 'x'.repeat(note.size) } : {}) };
      }),
    );
  }

  @GrpcStreamCall('Notes', 'Raw')
  raw(call: ServerDuplexStream<INote, ISeen>): Observable<never> | void {
    const [kind] = call.metadata.get('x-kind') as string[];
    if (kind === 'nothing') {
      call.emit('error', new Error('s3cret host'));
      return;
    }
    if (kind && kind !== 'held') return throwError(() => thrown[kind]!());
    call.on('data', (note: INote) => {
      call.write(seen(note));
      // Held until the test resumes it, from outside of the call.
      if (kind === 'held' && !held) {
        held = call;
        call.pause();
      }
    });
    call.on('end', () => call.end());
  }
}

@Controller('rest')
class RestController {
  @Get()
  list() {
    return ['note'];
  }
}

const appModule = ({ imports = [], providers = [] }: { imports?: object[]; providers?: Provider[] } = {}) => {
  @Module({
    imports: [
      LoggerModule,
      ContextModule,
      CqrsModule.forRoot({ observability: false }),
      HttpErrorsModule.forRoot({ statuses: { OUT_OF_STOCK: 409 } }),
      ...(imports as never[]),
    ],
    providers: [KeepHandler, AskHandler, NotedHandler, ...providers],
    controllers: [NotesController, RestController],
  })
  class AppModule {}
  return AppModule;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HIDDEN = 'An unexpected error occurred.';

describe.each(adapters)('connectGrpc on %s', (_name, adapter) => {
  let started: IStarted | undefined;
  let api: ReturnType<typeof notesClient>;

  const start = async (module: object = appModule(), configure: (app: INestApplication) => void = () => {}) => {
    started = await create(module, { adapter, configure });
    await started.app.startAllMicroservices();
    await started.app.listen(0, '127.0.0.1');
    api = notesClient(started.port);
  };

  beforeEach(() => {
    ran.length = 0;
    logged.length = 0;
    paused.clear();
    meet = undefined;
    held = undefined;
  });

  afterEach(async () => {
    api?.close();
    await started?.app.close();
    started = undefined;
  });

  it('should share the correlation id of the metadata with the commands, queries, events and the answer', async () => {
    await start();

    const { messages, headers, status } = await api.unary({ label: 'a', kind: 'buses' }, withCorrelationId('given-1')).done;

    expect(status.code).toBe(GrpcStatus.OK);
    expect(messages).toMatchObject([{ correlationId: 'given-1', inner: ['given-1', 'given-1'] }]);
    expect(ran).toStrictEqual(['unary given-1', 'event given-1']);
    expect(headers.get('x-correlation-id')).toStrictEqual(['given-1']);
    expect(status.metadata.get('x-correlation-id')).toStrictEqual([]);
  });

  it('should make a correlation id for a call without one', async () => {
    await start();

    const { messages, headers } = await api.unary({ kind: 'buses' }).done;

    const [id] = headers.get('x-correlation-id') as string[];
    expect(id).toMatch(UUID);
    expect(messages).toMatchObject([{ correlationId: id, inner: [id, id] }]);
    expect(ran).toStrictEqual([`unary ${id}`, `event ${id}`]);
  });

  it('should say the correlation id in the status of a call that fails before an answer', async () => {
    await start();

    const { status } = await api.unary({ kind: 'domain' }, withCorrelationId('failed-1')).done;

    expect(status.code).toBe(GrpcStatus.ABORTED);
    expect(status.metadata.get('x-correlation-id')).toStrictEqual(['failed-1']);
  });

  it('should keep the metadata that a handler sends', async () => {
    await start();

    const { headers } = await api.unary({ kind: 'metadata' }, withCorrelationId('own-1')).done;

    expect([headers.get('x-own'), headers.get('x-correlation-id')]).toStrictEqual([['kept'], ['own-1']]);
  });

  it('should not mix the contexts of two unary calls at the same time', async () => {
    await start();
    const both = barrier(2);
    meet = () => both();

    const answers = await Promise.all(['one', 'two'].map((id) => api.unary({ label: id }, withCorrelationId(id)).done));

    expect(answers.map(({ messages }) => messages[0]?.correlationId)).toStrictEqual(['one', 'two']);
  });

  it('should not mix the contexts of two server streams with interleaved messages', async () => {
    await start();
    const steps = [barrier(2), barrier(2), barrier(2)];
    meet = (index) => steps[index]!();

    const answers = await Promise.all(['one', 'two'].map((id) => api.serverStream({ label: id, count: 3 }, withCorrelationId(id)).done));

    expect(answers.map(({ messages }) => messages.map((message) => message.correlationId))).toStrictEqual([
      ['one', 'one', 'one'],
      ['two', 'two', 'two'],
    ]);
  });

  const interleave = async (calls: { call: { write(note: INote): void; end(): void } }[]) => {
    for (let index = 0; index < 3; index++) {
      for (const [client, { call }] of calls.entries()) {
        const expected = ran.length + 1;
        call.write({ label: `${client}.${index}` });
        await vi.waitFor(() => expect(ran).toHaveLength(expected));
      }
    }
    for (const { call } of calls) call.end();
  };

  it('should not mix the contexts of two client streams with interleaved messages', async () => {
    await start();
    const calls = ['one', 'two'].map((id) => api.clientStream(withCorrelationId(id)));

    await interleave(calls);
    const answers = await Promise.all(calls.map(({ done }) => done));

    expect(ran).toStrictEqual(['got 0.0 one', 'got 1.0 two', 'got 0.1 one', 'got 1.1 two', 'got 0.2 one', 'got 1.2 two']);
    expect(answers.map(({ messages }) => messages[0]?.inner)).toStrictEqual([
      ['one', 'one', 'one'],
      ['two', 'two', 'two'],
    ]);
  });

  it('should not mix the contexts of two bidirectional streams with interleaved messages', async () => {
    await start();
    const calls = ['one', 'two'].map((id) => api.bidi(withCorrelationId(id)));

    await interleave(calls);
    const answers = await Promise.all(calls.map(({ done }) => done));

    expect(ran).toStrictEqual(['got 0.0 one', 'got 1.0 two', 'got 0.1 one', 'got 1.1 two', 'got 0.2 one', 'got 1.2 two']);
    expect(answers.map(({ messages }) => messages.map((message) => message.correlationId))).toStrictEqual([
      ['one', 'one', 'one'],
      ['two', 'two', 'two'],
    ]);
  });

  it('should not mix the contexts of two @GrpcStreamCall handlers', async () => {
    await start();
    const calls = ['one', 'two'].map((id) => api.raw(withCorrelationId(id)));

    for (const [index, { call, outcome }] of [...calls, ...calls].entries()) {
      const expected = outcome.messages.length + 1;
      call.write({ label: `${index}` });
      await vi.waitFor(() => expect(outcome.messages).toHaveLength(expected));
    }
    for (const { call } of calls) call.end();
    const answers = await Promise.all(calls.map(({ done }) => done));

    expect(answers.map(({ messages }) => messages.map((message) => message.correlationId))).toStrictEqual([
      ['one', 'one'],
      ['two', 'two'],
    ]);
  });

  it('should keep the context of each bidirectional stream that waits for a slow reader', async () => {
    await start();
    const total = 100;
    const calls = ['one', 'two'].map((id) => {
      const stopped = deferred();
      paused.set(id, stopped.resolve);
      return { ...api.bidi(withCorrelationId(id)), id, stopped: stopped.promise };
    });

    for (const { call, id } of calls) {
      call.pause();
      for (let index = 0; index < total; index++) call.write({ label: id, size: 65_536 });
      call.end();
    }
    await Promise.all(calls.map(({ stopped }) => stopped));
    // The server has stopped reading, so the rest arrives from its connection later.
    expect(ran.length).toBeLessThan(2 * total);
    for (const { call } of calls) call.resume();
    const answers = await Promise.all(calls.map(({ done }) => done));

    expect(answers.map(({ status, messages }) => [status.code, messages.length])).toStrictEqual([
      [GrpcStatus.OK, total],
      [GrpcStatus.OK, total],
    ]);
    expect(answers.map(({ messages }) => [...new Set(messages.map((message) => message.correlationId))])).toStrictEqual([['one'], ['two']]);
  });

  // The `data` events of a resumed call run where `resume()` was called, such as in a queue shared by calls.
  it('should keep the context of a @GrpcStreamCall that is resumed from outside of it', async () => {
    await start();
    const { call, done } = api.raw(withCorrelationId('held-1', { 'x-kind': 'held' }));
    call.write({ label: 'a' });
    call.write({ label: 'b' });
    await vi.waitFor(() => expect(held?.readableLength).toBe(1));

    held!.resume();
    call.end();
    const { messages } = await done;

    expect(messages.map((message) => message.correlationId)).toStrictEqual(['held-1', 'held-1']);
  });

  describe('global enhancers', () => {
    const guard = (name: string) =>
      class implements CanActivate {
        canActivate(context: ExecutionContext): boolean {
          if (context.getType() !== 'rpc') return true;
          ran.push(`${name} ${correlationId()} ${currentExecutionContext()?.userId ?? 'anonymous'}`);
          if (name === 'provided') setPrincipal({ userId: 'user-1', tenantId: 'tenant-1' });
          return context.switchToRpc().getData<INote>().kind !== `deny ${name}`;
        }
      };

    @Injectable({ scope: Scope.REQUEST })
    class RequestGuard extends guard('request') {}

    const guarded = () =>
      start(
        appModule({
          providers: [
            { provide: APP_GUARD, useClass: guard('provided') },
            { provide: APP_GUARD, useClass: RequestGuard },
          ],
        }),
        // After connectGrpc.
        (app) => app.useGlobalGuards(new (guard('used'))()),
      );

    it('should run the global guards in the context of the call, whose principal reaches the handler', async () => {
      await guarded();

      const { messages, status } = await api.unary({}, withCorrelationId('guard-1')).done;

      expect(status.code).toBe(GrpcStatus.OK);
      expect(ran.map((line) => line.split(' ').slice(0, 2).join(' ')).sort()).toStrictEqual([
        'provided guard-1',
        'request guard-1',
        'unary guard-1',
        'used guard-1',
      ]);
      expect(messages).toMatchObject([{ userId: 'user-1', tenantId: 'tenant-1' }]);
    });

    it.each(['provided', 'used', 'request'])('should not run the handler that the guard %s rejects', async (name) => {
      await guarded();

      const { messages, status } = await api.unary({ kind: `deny ${name}` }).done;

      expect([status.code, status.details, messages]).toStrictEqual([GrpcStatus.PERMISSION_DENIED, 'Forbidden resource', []]);
      expect(statusDetails(status.metadata)).toMatchObject({ reason: 'FORBIDDEN' });
      expect(ran.filter((line) => line.startsWith('unary'))).toStrictEqual([]);
      expect(logged).toStrictEqual([]);
    });

    it('should apply the global pipes, such as the validation of HttpErrorsModule', async () => {
      await start();

      const invalid = await api.open({}).done;
      const valid = await api.open({ label: 'pot' }).done;

      expect(invalid.status.code).toBe(GrpcStatus.INVALID_ARGUMENT);
      expect(statusDetails(invalid.status.metadata)).toMatchObject({ reason: 'INVALID_REQUEST', violations: [['#/label', 'Must have a label']] });
      expect(valid.messages).toMatchObject([{ label: 'pot' }]);
      expect(ran).toStrictEqual(['open']);
    });

    it('should leave the global interceptors and filters to HTTP', async () => {
      const intercepted: string[] = [];
      class Interceptor implements NestInterceptor {
        intercept(context: ExecutionContext, next: CallHandler) {
          intercepted.push(context.getType());
          return next.handle();
        }
      }
      @Catch()
      class Filter extends BaseExceptionFilter {
        override catch(exception: unknown, host: ArgumentsHost): void {
          intercepted.push(`filter ${host.getType()}`);
          super.catch(exception, host);
        }
      }
      const used: ExceptionFilter = {
        catch: (_exception, host) => {
          intercepted.push(`used ${host.getType()}`);
          host.switchToHttp().getResponse<{ status(code: number): { send(body: string): void } }>().status(418).send('');
        },
      };
      await start(
        appModule({
          providers: [
            { provide: APP_INTERCEPTOR, useClass: Interceptor },
            { provide: APP_FILTER, useClass: Filter },
          ],
        }),
        (app) => {
          app.useGlobalInterceptors(new Interceptor());
          app.useGlobalFilters(used);
        },
      );

      expect((await api.unary({}).done).status.code).toBe(GrpcStatus.OK);
      expect((await api.unary({ kind: 'domain' }).done).status.code).toBe(GrpcStatus.ABORTED);
      expect(intercepted).toStrictEqual([]);

      const url = await started!.app.getUrl();
      expect((await fetch(`${url}/rest`)).status).toBe(200);
      expect((await fetch(`${url}/missing`)).status).toBe(418);
      // The interceptor of the provider and the used one, and the filter that the application added last.
      expect(intercepted).toStrictEqual(['http', 'http', 'used http']);
    });

    it('should reject with AuthModule every method that is not @Public()', async () => {
      const authenticator: IAuthenticator = { authenticate: () => Promise.resolve({ userId: 'user-1', tenantId: null }) };
      const AUTH = Symbol('AUTH');
      @Module({ providers: [{ provide: AUTH, useValue: authenticator }] })
      class IdentityModule {}
      await start(appModule({ imports: [IdentityModule, AuthModule.forRoot({ credentials: { api: { authenticator: AUTH } } })] }));

      const credentials = withCorrelationId('auth-1', { authorization: 'Bearer user-1' });
      const closed = await api.unary({}, credentials).done;
      const open = await api.open({ label: 'pot' }).done;

      expect([closed.status.code, closed.status.details, closed.messages]).toStrictEqual([GrpcStatus.INTERNAL, HIDDEN, []]);
      expect(open.status.code).toBe(GrpcStatus.OK);
      expect(ran).toStrictEqual(['open']);
      expect(logged).toMatchObject([{ message: 'gRPC call failed', fields: { method: '/notes.v1.Notes/Unary' } }]);
    });
  });

  describe('errors', () => {
    const expected: [string, GrpcStatus, string, string, string[][]?][] = [
      ['domain', GrpcStatus.ABORTED, 'No pots left', 'OUT_OF_STOCK'],
      ['invalid', GrpcStatus.INVALID_ARGUMENT, 'The request is not valid: 1 problem', 'INVALID_REQUEST', [['#/text', 'Must be a string']]],
      ['notFound', GrpcStatus.NOT_FOUND, 'No such note', 'NOT_FOUND'],
      ['list', GrpcStatus.INVALID_ARGUMENT, 'text is empty; size is negative', 'BAD_REQUEST'],
    ];
    const unexpected: [string, string][] = [
      ['undeclared', 'NOT_DECLARED'],
      ['crash', 'INTERNAL_ERROR'],
      ['internal', 'INTERNAL_ERROR'],
      ['textOnly', 'INTERNAL_ERROR'],
      ['downstream', 'INTERNAL_ERROR'],
      ['empty', 'INTERNAL_ERROR'],
    ];

    /** How each kind of handler fails with the error of `kind`, and the answers before. */
    const failures = {
      Unary: { answers: 0, call: (kind: string, metadata: Metadata) => api.unary({ kind }, metadata) },
      ServerStream: { answers: 1, call: (kind: string, metadata: Metadata) => api.serverStream({ kind }, metadata) },
      ClientStream: {
        answers: 0,
        call: (kind: string, metadata: Metadata) => {
          const watched = api.clientStream(metadata);
          watched.call.write({ kind });
          return watched;
        },
      },
      Bidi: {
        answers: 0,
        call: (kind: string, metadata: Metadata) => {
          const watched = api.bidi(metadata);
          watched.call.write({ kind });
          return watched;
        },
      },
      Raw: {
        answers: 0,
        call: (kind: string, metadata: Metadata) => {
          metadata.set('x-kind', kind);
          return api.raw(metadata);
        },
      },
    };

    // Those that never reach the filter: NestJS or the handler answers them.
    it.each(['Unary', 'ServerStream', 'Raw'] as const)('should hide and log a failure of %s outside the filters', async (method) => {
      await start();

      const { status, messages } = await failures[method].call('nothing', withCorrelationId('error-3')).done;

      expect([status.code, status.details, messages.length]).toStrictEqual([GrpcStatus.INTERNAL, HIDDEN, 0]);
      expect(logged).toStrictEqual([
        {
          level: 'error',
          message: 'gRPC call failed',
          fields: { error: expect.any(Error), code: 'INTERNAL', method: `/notes.v1.Notes/${method}`, correlationId: 'error-3' },
        },
      ]);
    });

    it('should join the messages of an RpcException', async () => {
      await start();

      const { status } = await api.unary({ kind: 'messages' }).done;

      expect([status.code, status.details]).toStrictEqual([GrpcStatus.INVALID_ARGUMENT, 'text is empty; size is negative']);
      expect(logged).toStrictEqual([]);
    });

    describe.each(Object.entries(failures))('in %s', (method, { answers, call }) => {
      it.each(expected)('should end with the status of %s, without a log', async (kind, code, details, reason, violations) => {
        await start();

        const { status, messages } = await call(kind, withCorrelationId('error-1')).done;

        expect([status.code, status.details, messages.length]).toStrictEqual([code, details, answers]);
        expect(statusDetails(status.metadata)).toStrictEqual({ code, message: details, reason, ...(violations ? { violations } : {}) });
        expect(logged).toStrictEqual([]);
      });

      it.each(unexpected)('should hide %s and log it once', async (kind, reason) => {
        await start();

        const { status, messages, headers } = await call(kind, withCorrelationId('error-2')).done;

        expect([status.code, status.details, messages.length]).toStrictEqual([GrpcStatus.INTERNAL, HIDDEN, answers]);
        expect(statusDetails(status.metadata)).toStrictEqual({ code: GrpcStatus.INTERNAL, message: HIDDEN, reason });
        expect(JSON.stringify([status.metadata.getMap(), headers?.getMap(), messages])).not.toContain('s3cret');
        expect(logged).toStrictEqual([
          {
            level: 'error',
            message: 'gRPC call failed',
            fields: { error: expect.anything(), code: 'INTERNAL', method: `/notes.v1.Notes/${method}`, correlationId: 'error-2' },
          },
        ]);
      });

      it('should keep the status of an RpcException chosen on purpose', async () => {
        await start();

        const { status } = await call('chosen', new Metadata()).done;

        expect([status.code, status.details]).toStrictEqual([GrpcStatus.ALREADY_EXISTS, 'Taken']);
        expect(statusDetails(status.metadata)).toBeUndefined();
        expect(logged).toStrictEqual([]);
      });
    });
  });
});

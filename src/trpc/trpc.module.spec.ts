import 'reflect-metadata';

import { setTimeout as sleep } from 'node:timers/promises';

import {
  Command,
  currentExecutionContext,
  Query,
  type ICommandBus,
  type ICommandHandler,
  type ILogger,
  type IQueryBus,
  type IQueryHandler,
} from '@jsisques/ddd-kit/application';
import { DomainException } from '@jsisques/ddd-kit/domain';
import { UnauthenticatedException, type IAuthenticator, type IAuthorizer } from '@jsisques/ddd-kit/transport';
import {
  Controller,
  Get,
  Global,
  HttpException,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ServiceUnavailableException,
  VersioningType,
  type INestApplication,
  type Provider,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Query as GraphqlQuery, Resolver } from '@nestjs/graphql';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { createTRPCClient, httpBatchLink, httpBatchStreamLink, httpLink, httpSubscriptionLink, TRPCClientError } from '@trpc/client';
import { initTRPC, lazy, TRPCError, type inferRouterInputs, type inferRouterOutputs } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { AUTHORIZER, AuthModule, currentPrincipal } from '../auth/index.js';
import { ContextModule } from '../context/index.js';
import { CommandHandler, COMMAND_BUS, CqrsModule, QUERY_BUS, QueryHandler } from '../cqrs/index.js';
import { GraphqlModule } from '../graphql/index.js';
import { HttpErrorsModule } from '../http/index.js';
import { MetricsModule } from '../metrics/index.js';
import { RateLimitModule } from '../rate-limit/index.js';
import { LOGGER, requirePermissions, trpc, TrpcModule, type ITrpcOptions, type TrpcRouterOf } from './index.js';

const ran: string[] = [];
const finished: string[] = [];

class CreateNote extends Command<{ id: string; correlationId: string | undefined }> {
  constructor(readonly text: string) {
    super();
  }
}

class WhoAmI extends Query<{ correlationId: string | undefined; userId: string | null | undefined; tenantId: string | null | undefined }> {}

@CommandHandler(CreateNote)
class CreateNoteHandler implements ICommandHandler<CreateNote> {
  execute({ text }: CreateNote) {
    ran.push(`create ${text}`);
    return Promise.resolve({ id: `note-${text}`, correlationId: currentExecutionContext()?.correlationId });
  }
}

const who = () => {
  const context = currentExecutionContext();
  return { correlationId: context?.correlationId, userId: context?.userId, tenantId: context?.tenantId };
};

@QueryHandler(WhoAmI)
class WhoAmIHandler implements IQueryHandler<WhoAmI> {
  execute() {
    return Promise.resolve(who());
  }
}

class OutOfStock extends DomainException {
  constructor() {
    super('OUT_OF_STOCK', 'No pots left');
  }
}

class Unregistered extends DomainException {
  constructor() {
    super('NOT_DECLARED', 'Nobody declared a status');
  }
}

const thrown = new Map<string, () => Error>([
  ['domain', () => new OutOfStock()],
  ['unregistered', () => new Unregistered()],
  ['http', () => new NotFoundException('No such note')],
  ['http 503', () => new ServiceUnavailableException()],
  ['crash', () => new Error('s3cret host')],
  ['unavailable', () => new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 's3cret host' })],
  ['purpose', () => new TRPCError({ code: 'CONFLICT', message: 'Taken', cause: new NotFoundException('s3cret') })],
]);

const errorOf = (kind: string): Error => {
  const create = thrown.get(kind);
  if (typeof create !== 'function') throw new TypeError(`No error is called ${kind}`);
  return create();
};

// A Standard Schema, as those of zod.
const textSchema = {
  '~standard': {
    version: 1 as const,
    vendor: 'test',
    validate: (value: unknown) =>
      typeof (value as { text?: unknown })?.text === 'string'
        ? { value: value as { text: string } }
        : { issues: [{ message: 'Must be a string', path: ['text'] }] },
    types: undefined as unknown as { input: { text: string }; output: { text: string } },
  },
};

const anything = (value: unknown) => value as string;

const recordingParser = (value: unknown) => {
  ran.push('parser');
  return value as string;
};

interface ITicks {
  readonly label: string;
  readonly count?: number;
  readonly size?: number;
}

const ticksInput = (value: unknown) => value as ITicks;

/** Yields after several asynchronous turns, until `count` or until the client leaves. */
async function* ticks({ label, count = 3, size = 0 }: ITicks, signal: AbortSignal | undefined) {
  try {
    for (let index = 0; index < count && !signal?.aborted; index++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await Promise.resolve();
      yield { label, index, ...who(), principal: currentPrincipal()?.userId, padding: 'x'.repeat(size) };
    }
  } finally {
    finished.push(`${label} ${currentExecutionContext()?.userId ?? 'anonymous'}`);
  }
}

let wake = () => {};

/** Yields once, and again after `wake`, with nothing in between. */
async function* idle(signal: AbortSignal | undefined) {
  try {
    while (!signal?.aborted) {
      yield who();
      await new Promise<void>((resolve) => {
        wake = resolve;
        signal?.addEventListener('abort', () => resolve(), { once: true });
      });
    }
  } finally {
    finished.push(`idle ${currentExecutionContext()?.userId ?? 'anonymous'}`);
  }
}

@Injectable()
class NotesRouter {
  constructor(
    @Inject(COMMAND_BUS) private readonly commands: ICommandBus,
    @Inject(QUERY_BUS) private readonly queries: IQueryBus,
  ) {}

  private readonly readers = trpc.procedure.use(requirePermissions('notes.read'));

  readonly router = trpc.router({
    create: trpc.procedure.input(textSchema).mutation(({ input }) => this.commands.dispatch(new CreateNote(input.text))),
    context: trpc.publicProcedure.query(() => this.queries.ask(new WhoAmI())),
    me: trpc.procedure.query(() => currentPrincipal()?.userId ?? null),
    write: trpc.procedure.use(requirePermissions('notes.write')).input(recordingParser).mutation(({ input }) => {
      ran.push(`write ${input}`);
      return input;
    }),
    publish: this.readers.use(requirePermissions('notes.write')).mutation(() => {
      ran.push('publish');
      return 'published';
    }),
    openWrite: trpc.publicProcedure.use(requirePermissions('notes.write')).query(() => currentPrincipal()?.userId),
    guarded: trpc.procedure.input(recordingParser).mutation(({ input }) => {
      ran.push(`guarded ${input}`);
      return input;
    }),
    ping: trpc.publicProcedure.query(() => {
      ran.push('ping');
      return 'pong';
    }),
    echo: trpc.publicProcedure.input(anything).query(({ input }) => input),
    empty: trpc.publicProcedure.mutation(() => 'done'),
    fail: trpc.publicProcedure.input(anything).query(({ input }): string => {
      throw errorOf(input);
    }),
    cancelled: trpc.publicProcedure.input(anything).query(async ({ input, signal }) => {
      ran.push('cancelled');
      try {
        // Rejects with an `AbortError`, as `fetch` does.
        await sleep(5000, undefined, { signal: input === 'timeout' ? AbortSignal.abort() : signal! });
      } catch (error) {
        finished.push((error as Error).name);
        throw input === 'crash' ? errorOf('crash') : error;
      }
    }),
    validate: trpc.publicProcedure.input(textSchema).query(({ input }) => input.text),
    parserThrows: trpc.publicProcedure
      .input((value: unknown): string => {
        throw errorOf(value as string);
      })
      .query(() => 'never'),
  });
}

@Injectable()
class EventsRouter {
  readonly router = trpc.router({
    ticks: trpc.publicProcedure.input(ticksInput).subscription(({ input, signal }) => ticks(input, signal)),
    secured: trpc.procedure.input(ticksInput).subscription(({ input, signal }) => ticks(input, signal)),
    restricted: trpc.procedure
      .use(requirePermissions('notes.write'))
      .input(ticksInput)
      .subscription(({ input, signal }) => ticks(input, signal)),
    idle: trpc.procedure.subscription(({ signal }) => idle(signal)),
    busy: trpc.publicProcedure.subscription((): AsyncIterable<number> => {
      ran.push('busy');
      throw new HttpException('Too many exports', 429);
    }),
    refused: trpc.publicProcedure.subscription((): AsyncIterable<number> => {
      throw new Error('s3cret broker');
    }),
    broken: trpc.publicProcedure.subscription(async function* () {
      yield 1;
      await Promise.resolve();
      throw new Error('s3cret broker');
    }),
  });
}

export const routers = { notes: NotesRouter, events: EventsRouter };
export type AppRouter = TrpcRouterOf<typeof routers>;

const tokens: string[] = [];
let authentication: Promise<void> | undefined;

const authenticator: IAuthenticator = {
  authenticate: async (token) => {
    tokens.push(token);
    if (token.startsWith('slow')) await authentication;
    const [userId = '', tenantId = null] = token.replace('slow-', '').split('.');
    if (!userId.startsWith('user')) throw new UnauthenticatedException();
    return { userId, tenantId };
  },
};

// user-1 can do everything, user-2 only reads, user-3 only writes.
const authorizer: IAuthorizer = {
  can: (userId, _tenantId, permission) =>
    Promise.resolve(userId === 'user-1' || permission === (userId === 'user-2' ? 'notes.read' : 'notes.write')),
};

const AUTH = Symbol('AUTH');

@Module({
  providers: [
    { provide: AUTH, useValue: authenticator },
    { provide: AUTHORIZER, useValue: authorizer },
  ],
})
class IdentityModule {}

const logged: { level: string; message: string; fields: Record<string, unknown> }[] = [];
const fakeLogger: ILogger = { log: (level, message, fields = {}) => void logged.push({ level, message, fields }) };

@Global()
@Module({ providers: [{ provide: LOGGER, useValue: fakeLogger }], exports: [LOGGER] })
class LoggerModule {}

@Controller('rest')
class RestController {
  @Get(':kind')
  fail(@Param('kind') kind: string): never {
    throw errorOf(kind);
  }
}

type Imports = NonNullable<Parameters<typeof Module>[0]['imports']>;

const auth = () => [IdentityModule, AuthModule.forRoot({ credentials: { api: { authenticator: AUTH } } })];

const appModule = ({
  options = {},
  imports = auth(),
  providers = [NotesRouter, EventsRouter, CreateNoteHandler, WhoAmIHandler],
  context = [ContextModule],
}: {
  options?: Partial<ITrpcOptions>;
  imports?: Imports;
  providers?: Provider[];
  context?: Imports;
} = {}) => {
  @Module({
    imports: [
      LoggerModule,
      ...context,
      CqrsModule.forRoot({ observability: false }),
      ...imports,
      TrpcModule.forRoot({ routers, maxBatchSize: 10, maxSubscriptions: 5, ...options }),
    ],
    providers,
    controllers: [RestController],
  })
  class AppModule {}
  return AppModule;
};

const errorStatuses = () => HttpErrorsModule.forRoot({ statuses: { OUT_OF_STOCK: 409 } });

@Resolver()
class PingResolver {
  @GraphqlQuery(() => Boolean)
  ping(): boolean {
    return true;
  }
}

@Module({ providers: [PingResolver] })
class PingModule {}

interface IEvent {
  readonly event: string;
  readonly data: string;
  readonly id: string;
}

/** The events of an SSE body, one at a time. */
async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<IEvent> {
  const decoder = new TextDecoder();
  let buffer = '';
  let id = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop()!;
    for (const block of blocks) {
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        const [field, value = ''] = line.split(/: ?(.*)/s);
        if (field === 'event') event = value;
        if (field === 'data') data.push(value);
        if (field === 'id') id = value;
      }
      if (data.length > 0 || event !== 'message') yield { event, data: data.join('\n'), id };
    }
  }
}

/** Node.js 26 has no EventSource, and the browser one sends no header: the part that the link of tRPC uses. */
class FetchEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = 0;
  private readonly abort = new AbortController();

  constructor(
    readonly url: string,
    private readonly init: { headers?: Record<string, string> } = {},
  ) {
    super();
    void this.run();
  }

  close(): void {
    this.readyState = this.CLOSED;
    this.abort.abort();
  }

  private async run(): Promise<void> {
    while (this.readyState !== this.CLOSED) {
      try {
        const response = await fetch(this.url, { headers: this.init.headers ?? {}, signal: this.abort.signal });
        this.readyState = this.OPEN;
        for await (const { event, data, id } of events(response.body!)) {
          this.dispatchEvent(new MessageEvent(event, { data, lastEventId: id }));
        }
      } catch {
        // Closed, or the server is gone.
      }
      if (this.abort.signal.aborted) return;
      this.readyState = this.CONNECTING;
      this.dispatchEvent(new Event('error'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

const adapters = [
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
] as const;

describe.each(adapters)('TrpcModule on %s', (name, adapter) => {
  let app: INestApplication | undefined;
  let url: string;
  const open: AbortController[] = [];

  const start = async (module: object = appModule(), configure: (app: INestApplication) => void = () => {}) => {
    app = await NestFactory.create(module as never, adapter(), { logger: false, abortOnError: false });
    configure(app);
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  };

  const bearer = (token?: string): Record<string, string> => (token === undefined ? {} : { authorization: `Bearer ${token}` });

  const client = (token?: string, headers: Record<string, string> = {}) =>
    createTRPCClient<AppRouter>({ links: [httpLink({ url: `${url}/trpc`, headers: { ...bearer(token), ...headers } })] });

  const get = (path: string, input?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}/trpc/${path}${input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify(input))}`}`, {
      headers,
      signal: AbortSignal.timeout(2000),
    });

  const post = (path: string, body: string | undefined, headers: Record<string, string> = {}) =>
    fetch(`${url}/trpc/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(2000),
    });

  interface IAnswer {
    result?: { data: unknown };
    error?: { message: string; data: Record<string, unknown> };
  }
  const answer = async (response: Response) => (await response.json()) as IAnswer;

  const subscribe = async (path: string, input?: unknown, headers: Record<string, string> = {}) => {
    const controller = new AbortController();
    open.push(controller);
    const response = await fetch(`${url}/trpc/${path}${input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify(input))}`}`, {
      headers,
      signal: controller.signal,
    });
    const stream = events(response.body!);
    const next = async () => (await stream.next()).value as IEvent | undefined;
    // Past the event that only says that the stream is open.
    const data = async () => {
      let event = await next();
      while (event && event.event === 'connected') event = await next();
      return event && { event: event.event, value: JSON.parse(event.data || 'null') as Record<string, unknown> };
    };
    const rest = async () => {
      const all: string[] = [];
      for (let event = await next(); event; event = await next()) all.push(event.event);
      return all;
    };
    return { response, next, data, rest, close: () => controller.abort() };
  };

  const endless = (label: string): ITicks => ({ label, count: 100_000 });
  const statusOf = async (subscription: Awaited<ReturnType<typeof subscribe>>) => {
    const event = await subscription.data();
    return event?.event === 'serialized-error' ? (event.value['data'] as { httpStatus: number }).httpStatus : 200;
  };

  beforeEach(() => {
    ran.length = 0;
    finished.length = 0;
    logged.length = 0;
    tokens.length = 0;
    authentication = undefined;
  });

  afterEach(async () => {
    // First: the shutdown waits on timers.
    vi.restoreAllMocks();
    vi.useRealTimers();
    for (const controller of open.splice(0)) controller.abort();
    await app?.close();
    app = undefined;
    vi.unstubAllEnvs();
  });

  it('should run a router with its dependencies of NestJS, and give its client the types of AppRouter', async () => {
    await start();
    const api = client('user-1');

    const created = await api.notes.create.mutate({ text: 'pot' });

    expect(created.id).toBe('note-pot');
    expect(await api.notes.ping.query()).toBe('pong');
    expectTypeOf<inferRouterInputs<AppRouter>['notes']['create']>().toEqualTypeOf<{ text: string }>();
    // JSON has no undefined.
    expectTypeOf<inferRouterOutputs<AppRouter>['notes']['create']>().toEqualTypeOf<{ id: string; correlationId?: string }>();
    expectTypeOf(api.notes.create.mutate).parameter(0).toEqualTypeOf<{ text: string }>();
    expectTypeOf(api.notes.ping.query).returns.resolves.toEqualTypeOf<string>();
    // @ts-expect-error: no such namespace
    const unknown = () => api.nope.create;
    expect(unknown).toBeTypeOf('function');
    // @ts-expect-error: text is a string
    await expect(api.notes.create.mutate({ text: 1 })).rejects.toThrow(TRPCClientError);
  });

  it('should give each key of routers its namespace, also two keys with one class', async () => {
    const shared = { notes: NotesRouter, archive: NotesRouter };
    await start(appModule({ options: { routers: shared } }));
    const api = createTRPCClient<TrpcRouterOf<typeof shared>>({ links: [httpLink({ url: `${url}/trpc` })] });

    expect(await Promise.all([api.notes.ping.query(), api.archive.ping.query()])).toStrictEqual(['pong', 'pong']);
  });

  it('should answer to httpBatchLink and httpBatchStreamLink, and to a mutation without input', async () => {
    await start();

    for (const link of [httpBatchLink, httpBatchStreamLink]) {
      const api = createTRPCClient<AppRouter>({ links: [link({ url: `${url}/trpc`, headers: bearer('user-1') })] });

      const [first, second] = await Promise.all([api.notes.create.mutate({ text: 'a' }), api.notes.create.mutate({ text: 'b' })]);

      expect([first.id, second.id]).toStrictEqual(['note-a', 'note-b']);
      expect(await Promise.all([api.notes.ping.query(), api.notes.me.query()])).toStrictEqual(['pong', 'user-1']);
      expect(await api.notes.empty.mutate()).toBe('done');
    }
    expect(await client().notes.empty.mutate()).toBe('done');
  });

  it('should take a string as the input of a mutation, on Express with a JSON parser that is not strict', async () => {
    await start(appModule(), (application) => {
      if (name === 'Express') (application as NestExpressApplication).useBodyParser('json', { strict: false });
    });

    expect(await client('user-1').notes.guarded.mutate('pot')).toBe('pot');
  });

  it('should take inputs with any character, and a batch with a path over 100 characters', async () => {
    await start(appModule({ options: { maxBatchSize: 30 } }));
    const text = 'a/b?c=d&e%20 ñ';

    expect(await client().notes.echo.query(text)).toBe(text);
    const api = createTRPCClient<AppRouter>({ links: [httpBatchLink({ url: `${url}/trpc` })] });
    expect(await Promise.all(Array.from({ length: 30 }, () => api.notes.ping.query()))).toHaveLength(30);
  });

  it('should answer 404 to a procedure that does not exist, decoding the path once', async () => {
    await start();

    const response = await get('notes.pi%256Eg');

    expect(response.status).toBe(404);
    expect((await answer(response)).error?.message).toBe('No procedure found on path "notes.pi%6Eg"');
    expect(ran).toStrictEqual([]);
  });

  it('should give commands and queries the correlation id of the request, and answer it in x-correlation-id', async () => {
    await start();
    const headers = { ...bearer('user-1'), 'x-correlation-id': 'call-1' };

    const command = await post('notes.create', JSON.stringify({ text: 'pot' }), headers);
    const query = await get('notes.context', undefined, headers);

    expect(command.headers.get('x-correlation-id')).toBe('call-1');
    expect(query.headers.get('x-correlation-id')).toBe('call-1');
    expect((await answer(command)).result?.data).toMatchObject({ correlationId: 'call-1' });
    expect((await answer(query)).result?.data).toMatchObject({ correlationId: 'call-1' });
  });

  it.each([
    ['domain', 409, 'OUT_OF_STOCK'],
    ['unregistered', undefined, undefined],
    ['http', 404, 'NOT_FOUND'],
    ['crash', 500, 'INTERNAL_ERROR'],
  ])('should answer a %s exception with the code and status of REST', async (kind, status, code) => {
    await start(appModule({ imports: [...auth(), errorStatuses()] }));
    const rest = await fetch(`${url}/rest/${kind}`, { headers: bearer('user-1') });
    const problem = (await rest.json()) as { code: string; status: number };
    if (status !== undefined) expect(problem).toMatchObject({ code, status });

    for (const path of ['notes.fail', 'notes.parserThrows']) {
      const response = await get(path, kind);

      // A parser that throws is an input that the schema rejects, unless the kit knows the exception.
      if (path === 'notes.parserThrows' && kind === 'crash') continue;
      expect(response.status).toBe(problem.status);
      expect((await answer(response)).error?.data['problem']).toStrictEqual({ code: problem.code, status: problem.status });
    }
  });

  it('should answer an input that its schema rejects with 400 and its issues', async () => {
    await start();

    const response = await get('notes.validate', { text: 1 });

    expect(response.status).toBe(400);
    expect((await answer(response)).error?.data['problem']).toStrictEqual({
      code: 'INVALID_REQUEST',
      status: 400,
      errors: [{ pointer: '#/text', detail: 'Must be a string' }],
    });
    expect(logged).toStrictEqual([]);
  });

  it('should keep the code of a TRPCError thrown on purpose', async () => {
    await start();

    const response = await get('notes.fail', 'purpose');

    expect(response.status).toBe(409);
    expect((await answer(response)).error).toMatchObject({ message: 'Taken', data: { code: 'CONFLICT' } });
  });

  it.each(['development', 'production'])('should log a 5xx once and show nothing internal with NODE_ENV %s', async (environment) => {
    vi.stubEnv('NODE_ENV', environment);
    await start();

    for (const kind of ['crash', 'unavailable']) {
      logged.length = 0;
      const response = await get('notes.fail', kind, { 'x-correlation-id': 'call-1' });
      const body = await response.text();

      expect(response.status).toBe(500);
      expect(body).not.toContain('s3cret');
      expect(body).not.toContain('stack');
      expect(logged).toStrictEqual([
        {
          level: 'error',
          message: 'tRPC call failed',
          fields: { error: expect.objectContaining({ message: 's3cret host' }), code: 'INTERNAL_ERROR', status: 500, path: 'notes.fail', correlationId: 'call-1' },
        },
      ]);
    }
  });

  it.each([
    ['not log the AbortError', 'signal', []],
    ['log any other error', 'crash', [{ level: 'error', fields: { error: { message: 's3cret host' }, status: 500, path: 'notes.cancelled' } }]],
  ])('should %s of a query whose client has left', async (_, input, expected) => {
    await start();
    const controller = new AbortController();
    const call = fetch(`${url}/trpc/notes.cancelled?input=${encodeURIComponent(JSON.stringify(input))}`, { signal: controller.signal });
    await vi.waitFor(() => expect(ran).toStrictEqual(['cancelled']));

    controller.abort();
    await expect(call).rejects.toThrow();
    await vi.waitFor(() => expect(finished).toStrictEqual(['AbortError']));
    await sleep(50);

    expect(logged).toMatchObject(expected);
  });

  it('should log an AbortError while the client is still connected', async () => {
    await start();

    expect((await get('notes.cancelled', 'timeout')).status).toBe(500);

    expect(logged).toMatchObject([{ level: 'error', fields: { error: { name: 'AbortError' }, status: 500, path: 'notes.cancelled' } }]);
  });

  it('should log a ServiceUnavailableException that a procedure throws', async () => {
    await start();

    expect((await get('notes.fail', 'http 503')).status).toBe(503);

    expect(logged).toMatchObject([{ level: 'error', fields: { error: new ServiceUnavailableException(), status: 503, path: 'notes.fail' } }]);
  });

  it.each(['events.refused', 'events.broken'])('should log the error of a %s subscription once and show nothing internal', async (path) => {
    vi.stubEnv('NODE_ENV', 'development');
    await start();

    const subscription = await subscribe(path, undefined, { 'x-correlation-id': 'call-1' });
    let event = await subscription.data();
    while (event?.event === 'message') event = await subscription.data();

    expect(event?.event).toBe('serialized-error');
    expect(event?.value).toMatchObject({ data: { httpStatus: 500 } });
    expect(JSON.stringify(event)).not.toContain('s3cret');
    expect(JSON.stringify(event)).not.toContain('stack');
    expect(logged).toStrictEqual([
      {
        level: 'error',
        message: 'tRPC call failed',
        fields: { error: new Error('s3cret broker'), code: 'INTERNAL_ERROR', status: 500, path, correlationId: 'call-1' },
      },
    ]);
  });

  it.each([
    ['notes.me', 'no token', {}],
    ['notes.write', 'no token', {}],
    ['notes.write', 'a rejected token', bearer('expired')],
    ['notes.openWrite', 'no token', {}],
  ])('should answer 401 to %s with %s, and run neither the procedure nor its parser', async (path, _case, headers) => {
    await start();

    const response = path === 'notes.write' ? await post(path, '["x"]', headers) : await get(path, undefined, headers);

    expect(response.status).toBe(401);
    expect((await answer(response)).error?.data['problem']).toStrictEqual({ code: 'UNAUTHORIZED', status: 401 });
    expect(ran).toStrictEqual([]);
  });

  it.each([
    ['notes.write', 'user-2'],
    ['notes.publish', 'user-2'],
    ['notes.publish', 'user-3'],
    ['notes.openWrite', 'user-2'],
  ])('should answer 403 to %s of %s, without every permission, and run nothing', async (path, user) => {
    await start();

    const response = path === 'notes.openWrite' ? await get(path, undefined, bearer(user)) : await post(path, '["x"]', bearer(user));

    expect(response.status).toBe(403);
    expect((await answer(response)).error?.data['problem']).toStrictEqual({ code: 'FORBIDDEN', status: 403 });
    expect(ran).toStrictEqual([]);
  });

  it('should run a procedure for a user with its permissions, and a public one for anyone', async () => {
    await start();

    expect(await client('user-1').notes.publish.mutate()).toBe('published');
    expect(await client('user-3').notes.openWrite.query()).toBe('user-3');
    expect(await client().notes.ping.query()).toBe('pong');
    expect(await client('expired').notes.ping.query()).toBe('pong');
  });

  it('should not stop the other calls of a batch, and verify the credential once', async () => {
    await start();

    const anonymous = await get('notes.ping,notes.me?batch=1');
    expect(anonymous.status).toBe(207);
    expect(await anonymous.json()).toMatchObject([{ result: { data: 'pong' } }, { error: { data: { httpStatus: 401 } } }]);

    const signed = await get('notes.me,notes.openWrite,notes.me?batch=1', undefined, bearer('user-2'));
    expect(await signed.json()).toMatchObject([{ result: { data: 'user-2' } }, { error: { data: { httpStatus: 403 } } }, { result: { data: 'user-2' } }]);
    expect(tokens).toStrictEqual(['user-2']);
  });

  it('should fail closed a procedure with permissions without AuthModule', async () => {
    await start(appModule({ imports: [], options: { allowAnonymous: true } }));

    const response = await post('notes.write', '["x"]');

    expect(response.status).toBe(500);
    expect(ran).toStrictEqual([]);
    expect(logged).toMatchObject([{ fields: { error: new Error('TrpcModule: requirePermissions needs AuthModule.') } }]);
    expect((await get('notes.me')).status).toBe(200);
  });

  it.each([{}, { allowAnonymous: false }])('should not start without AuthModule and %o', async (options) => {
    await expect(start(appModule({ options, imports: [] }))).rejects.toThrow(
      'TrpcModule: import AuthModule, or set allowAnonymous to serve the procedures to anyone.',
    );
  });

  it('should still ask for a credential with AuthModule and allowAnonymous', async () => {
    await start(appModule({ options: { allowAnonymous: true } }));

    expect((await get('notes.me')).status).toBe(401);
  });

  it('should not start without ContextModule', async () => {
    await expect(start(appModule({ context: [], imports: [], options: { allowAnonymous: true } }))).rejects.toThrow(
      'TrpcModule: import ContextModule in the root module.',
    );
  });

  it('should not start with a router that no module provides', async () => {
    await expect(start(appModule({ providers: [NotesRouter, CreateNoteHandler, WhoAmIHandler] }))).rejects.toThrow(
      'TrpcModule: no module provides EventsRouter.',
    );
  });

  const other = initTRPC.create();

  it.each([
    ['of another initTRPC', () => other.router({ admin: other.router({ reset: other.procedure.query(() => 1) }) }), 'tools.admin.reset'],
    [
      'of another initTRPC with a middleware of the kit only for permissions',
      () => other.router({ reset: other.procedure.use(({ next }) => next()).query(() => 1) }),
      'tools.reset',
    ],
  ])('should not start with a procedure %s', async (_case, router, path) => {
    @Injectable()
    class ForeignRouter {
      readonly router = router();
    }

    await expect(start(appModule({ options: { routers: { tools: ForeignRouter } }, providers: [ForeignRouter] }))).rejects.toThrow(
      `TrpcModule: build the procedure "${path}" with trpc of @jsisques/nestjs-kit/trpc: any other one runs without authentication.`,
    );
  });

  it('should not start with a lazy router, whose procedures cannot be checked at startup', async () => {
    @Injectable()
    class LazyRouter {
      readonly router = trpc.router({ admin: lazy(() => Promise.resolve(other.router({}))) });
    }

    await expect(start(appModule({ options: { routers: { lazy: LazyRouter } }, providers: [LazyRouter] }))).rejects.toThrow(
      'TrpcModule: LazyRouter has a lazy router, whose procedures cannot be checked at startup.',
    );
  });

  it('should run a batch of maxBatchSize, and no procedure of a longer one', async () => {
    await start(appModule({ options: { maxBatchSize: 2 } }));

    expect((await get('notes.ping,notes.ping?batch=1')).status).toBe(200);
    ran.length = 0;
    expect((await get('notes.ping,notes.ping,notes.ping?batch=1')).status).toBe(400);
    expect(ran).toStrictEqual([]);
  });

  it('should run a mutation with an empty JSON body, and refuse one without a content type', async () => {
    await start();

    expect((await post('notes.empty', undefined, { 'content-length': '0' })).status).toBe(200);
    expect((await fetch(`${url}/trpc/notes.empty`, { method: 'POST' })).status).toBe(415);
  });

  it.each(['multipart/form-data; boundary=x', 'application/octet-stream', 'Application/Octet-Stream'])(
    'should answer 415 to a POST with %s, and run nothing',
    async (type) => {
      await start(appModule({ imports: [], options: { allowAnonymous: true } }));

      const response = await post('notes.empty', '--x--', { 'content-type': type });

      expect(response.status).toBe(415);
      expect(logged).toStrictEqual([]);
    },
  );

  it('should keep the CORS headers of the application, with Origin in Vary', async () => {
    await start(appModule(), (application) => application.enableCors({ origin: ['https://app.example'], credentials: true }));

    const response = await get('notes.ping', undefined, { origin: 'https://app.example' });

    expect(response.headers.get('access-control-allow-origin')).toBe('https://app.example');
    expect(response.headers.get('vary')?.toLowerCase().split(/,\s*/)).toEqual(expect.arrayContaining(['origin', 'trpc-accept', 'accept']));
    const preflight = await fetch(`${url}/trpc/notes.ping`, {
      method: 'OPTIONS',
      headers: { origin: 'https://app.example', 'access-control-request-method': 'POST' },
    });
    expect(preflight.status).toBe(204);
  });

  it('should answer 204 to HEAD without running anything', async () => {
    await start();

    const response = await fetch(`${url}/trpc/notes.ping`, { method: 'HEAD' });

    expect([response.status, ran]).toStrictEqual([204, []]);
  });

  it('should follow the path, the global prefix and the versioning of the application', async () => {
    await start(appModule({ options: { path: 'rpc' } }), (application) => {
      application.setGlobalPrefix('api');
      application.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    });

    const response = await fetch(`${url}/api/v1/rpc/notes.ping`);

    expect(await response.json()).toStrictEqual({ result: { data: 'pong' } });
    expect((await get('notes.ping')).status).toBe(404);
  });

  it('should be covered by RateLimitModule', async () => {
    await start(appModule({ imports: [...auth(), RateLimitModule.forRoot({ limit: 2, windowMs: 60_000 })] }));

    const statuses = [];
    for (let index = 0; index < 3; index++) statuses.push((await get('notes.ping')).status);

    expect(statuses).toStrictEqual([200, 200, 429]);
    expect(ran).toStrictEqual(['ping', 'ping']);
  });

  it('should be measured by MetricsModule with the template of its route, and nothing of the request', async () => {
    await start(appModule({ imports: [...auth(), MetricsModule.forRoot({ allowAnonymous: true, process: false })], options: { maxBatchSize: 30 } }));

    await get('notes.echo', 's3cret-input');
    await get(`${Array(30).fill('notes.ping').join(',')}?batch=1`);
    const metrics = await (await fetch(`${url}/metrics`)).text();

    const counts = metrics.split('\n').filter((line) => line.startsWith('http_server_request_duration_seconds_count') || line.startsWith('http_server_request_duration_count'));
    expect(counts.filter((line) => !line.includes('/metrics'))).toStrictEqual([expect.stringMatching(/http_route="\/trpc\/\*(path)?".* 2$/)]);
    expect(metrics).not.toContain('s3cret');
    expect(metrics).not.toContain('ping');
  });

  it('should stream to httpSubscriptionLink', async () => {
    await start();
    const api = createTRPCClient<AppRouter>({
      links: [httpSubscriptionLink({ url: `${url}/trpc`, EventSource: FetchEventSource as never, eventSourceOptions: { headers: bearer('user-1') } as never })],
    });
    const received: number[] = [];

    await new Promise<void>((resolve, reject) => {
      api.events.secured.subscribe(
        { label: 'link' },
        { onData: (value) => void received.push(value.index), onComplete: resolve, onError: reject },
      );
    });

    expect(received).toStrictEqual([0, 1, 2]);
  });

  it.each([0, 256 * 1024])('should keep each overlapping subscription in its own context, with %d bytes per event', async (size) => {
    await start();
    const users = ['user-1', 'user-2'];

    const subscriptions = await Promise.all(
      users.map((user) => subscribe('events.secured', { label: user, count: 20, size }, { ...bearer(`${user}.${user}-tenant`), 'x-correlation-id': `call-${user}` })),
    );
    const received = await Promise.all(
      subscriptions.map(async (subscription) => {
        const all: Record<string, unknown>[] = [];
        for (let event = await subscription.data(); event?.event === 'message'; event = await subscription.data()) all.push(event.value);
        return all;
      }),
    );

    for (const [index, user] of users.entries()) {
      expect(received[index]).toHaveLength(20);
      for (const value of received[index]!) {
        expect(value).toMatchObject({ correlationId: `call-${user}`, userId: user, tenantId: `${user}-tenant`, principal: user });
      }
    }
    await vi.waitFor(() => expect([...finished].sort()).toStrictEqual(['user-1 user-1', 'user-2 user-2']));
  });

  it('should stop the generator of a subscription when the client leaves', async () => {
    await start();
    const subscription = await subscribe('events.secured', endless('left'), bearer('user-1'));
    await subscription.data();

    subscription.close();

    await vi.waitFor(() => expect(finished).toStrictEqual(['left user-1']));
  });

  it('should write a ping every 15 seconds to an idle subscription, and keep the context of its generator', async () => {
    await start();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const subscription = await subscribe('events.idle', undefined, { ...bearer('user-1.acme'), 'x-correlation-id': 'call-idle' });
    const context = { correlationId: 'call-idle', userId: 'user-1', tenantId: 'acme' };

    // The client of tRPC reconnects on its own when nothing arrives for that long.
    expect(await subscription.next()).toMatchObject({ event: 'connected', data: '{"reconnectAfterInactivityMs":45000}' });
    expect(await subscription.data()).toStrictEqual({ event: 'message', value: context });
    for (let index = 0; index < 2; index++) {
      const event = subscription.next();
      let arrived = false;
      void event.then(() => (arrived = true));
      await vi.advanceTimersByTimeAsync(14_999);
      await new Promise((resolve) => setImmediate(resolve));
      expect(arrived).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await event).toMatchObject({ event: 'ping', data: '' });
    }
    wake();
    expect(await subscription.data()).toStrictEqual({ event: 'message', value: context });
  });

  it('should not give the pings to the client as events', async () => {
    await start();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pings = vi.fn<() => void>();
    class PingedEventSource extends FetchEventSource {
      constructor(...args: ConstructorParameters<typeof FetchEventSource>) {
        super(...args);
        this.addEventListener('ping', pings);
      }
    }
    const api = createTRPCClient<AppRouter>({
      links: [httpSubscriptionLink({ url: `${url}/trpc`, EventSource: PingedEventSource as never, eventSourceOptions: { headers: bearer('user-1') } as never })],
    });
    const onData = vi.fn<(value: unknown) => void>();
    const subscription = api.events.idle.subscribe(undefined, { onData });
    await vi.waitFor(() => expect(onData).toHaveBeenCalledOnce());

    await vi.advanceTimersByTimeAsync(15_000);
    await vi.waitFor(() => expect(pings).toHaveBeenCalledOnce());
    wake();
    await vi.waitFor(() => expect(onData).toHaveBeenCalledTimes(2));
    // The fetch of Node.js closes its connection with a timer.
    vi.useRealTimers();
    subscription.unsubscribe();

    expect(onData.mock.calls).toStrictEqual([[expect.objectContaining({ userId: 'user-1' })], [expect.objectContaining({ userId: 'user-1' })]]);
  });

  it.each([
    ['the client leaves', (subscription: { close: () => void }) => subscription.close()],
    ['maxSubscriptionMs', () => vi.advanceTimersByTimeAsync(5000)],
    [
      'the shutdown',
      async () => {
        await app!.close();
        app = undefined;
      },
    ],
  ])('should stop the ping after %s', async (_end, end) => {
    await start(appModule({ options: { maxSubscriptionMs: 20_000 } }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    // Only the timers of the ping: the fetch of Node.js has its own.
    const timers = vi.spyOn(globalThis, 'setTimeout');
    const scheduled = () => timers.mock.calls.filter(([, delay]) => delay === 15_000).length;
    const subscription = await subscribe('events.idle', undefined, bearer('user-1'));
    await subscription.data();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await subscription.data()).toStrictEqual({ event: 'ping', value: null });
    expect(scheduled()).toBeGreaterThan(0);

    await end(subscription);

    await vi.waitFor(() => expect(finished).toStrictEqual(['idle user-1']));
    timers.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(scheduled()).toBe(0);
  });

  it.each([
    ['alone', () => appModule()],
    [
      'next to GraphqlModule',
      () => appModule({ imports: [...auth(), PingModule, GraphqlModule.forRoot({ autoSchemaFile: true, maxComplexity: 10 })] }),
    ],
  ])('should not let an open subscription block the shutdown, and end it without the return event: %s', async (_case, module) => {
    await start(module());
    const subscription = await subscribe('events.ticks', endless('open'));
    await subscription.data();
    const rest = subscription.rest();
    const before = Date.now();

    await app!.close();
    app = undefined;

    expect(Date.now() - before).toBeLessThan(1500);
    expect(await rest).not.toContain('return');
    await vi.waitFor(() => expect(finished).toStrictEqual(['open anonymous']));
  });

  it('should answer 503 to a subscription that opens while the application shuts down, and not log it', async () => {
    await start();
    let release = () => {};
    authentication = new Promise((resolve) => (release = resolve));
    const subscription = subscribe('events.secured', endless('late'), bearer('slow-user-1'));
    await vi.waitFor(() => expect(tokens).toStrictEqual(['slow-user-1']));

    const closed = app!.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();

    expect(await statusOf(await subscription)).toBe(503);
    await closed;
    app = undefined;
    expect(logged).toStrictEqual([]);
  });

  it('should refuse a subscription over maxSubscriptions by user and tenant, or by IP, and free its place when it closes', async () => {
    await start(appModule({ options: { maxSubscriptions: 1 } }));
    const openFor = async (token: string | undefined, path = token === undefined ? 'events.ticks' : 'events.secured') => {
      const subscription = await subscribe(path, endless(token ?? 'anonymous'), bearer(token));
      expect(subscription.response.status).toBe(200);
      return { status: await statusOf(subscription), close: subscription.close };
    };

    const first = await openFor('user-1.acme');
    const anonymous = await openFor(undefined);
    expect([first.status, anonymous.status]).toStrictEqual([200, 200]);
    expect((await openFor('user-1.acme')).status).toBe(429);
    expect((await openFor(undefined)).status).toBe(429);
    expect((await openFor('user-2.acme')).status).toBe(200);
    expect((await openFor('user-1.other')).status).toBe(200);
    expect(logged).toStrictEqual([]);

    first.close();
    anonymous.close();

    await vi.waitFor(async () => expect((await openFor('user-1.acme')).status).toBe(200));
    await vi.waitFor(async () => expect((await openFor(undefined)).status).toBe(200));
  });

  it('should let the client of tRPC try again over maxSubscriptions, until a place is free', async () => {
    await start(appModule({ options: { maxSubscriptions: 1 } }));
    const first = await subscribe('events.secured', endless('first'), bearer('user-1'));
    expect(await statusOf(first)).toBe(200);
    const api = createTRPCClient<AppRouter>({
      links: [httpSubscriptionLink({ url: `${url}/trpc`, EventSource: FetchEventSource as never, eventSourceOptions: { headers: bearer('user-1') } as never })],
    });
    const onError = vi.fn<(error: unknown) => void>();
    const onData = vi.fn<(value: unknown) => void>();
    const statuses: unknown[] = [];
    const subscription = api.events.secured.subscribe(endless('second'), {
      onData,
      onError,
      onConnectionStateChange: ({ error }) => void statuses.push((error?.data as { problem?: { status: number } } | undefined)?.problem?.status),
    });
    await vi.waitFor(() => expect(statuses).toContain(429));
    expect(onData).not.toHaveBeenCalled();

    first.close();

    await vi.waitFor(() => expect(onData).toHaveBeenCalled());
    subscription.unsubscribe();
    expect(onError).not.toHaveBeenCalled();
  });

  it('should not let the client of tRPC try again after a 429 of the procedure', async () => {
    await start();
    const api = createTRPCClient<AppRouter>({ links: [httpSubscriptionLink({ url: `${url}/trpc`, EventSource: FetchEventSource as never })] });

    const error = await new Promise((resolve) => {
      const subscription = api.events.busy.subscribe(undefined, {
        onError: (received) => {
          clearTimeout(timer);
          resolve(received);
        },
      });
      // Without an error, it would try again for ever. Below the timeout of the test.
      const timer = setTimeout(() => {
        subscription.unsubscribe();
        resolve(undefined);
      }, 4000);
    });

    expect(error).toMatchObject({ data: { problem: { status: 429 } } });
    expect(ran).toStrictEqual(['busy']);
  });

  it('should not count a subscription whose client left before it opened', async () => {
    await start(appModule({ options: { maxSubscriptions: 1 } }));
    let release = () => {};
    authentication = new Promise((resolve) => (release = resolve));
    const gone = subscribe('events.secured', endless('gone'), bearer('slow-user-1')).catch(() => 'aborted');
    await vi.waitFor(() => expect(tokens).toStrictEqual(['slow-user-1']));

    open.at(-1)!.abort();
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    await gone;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(await statusOf(await subscribe('events.secured', endless('next'), bearer('user-1')))).toBe(200);
  });

  it('should end a subscription after maxSubscriptionMs, so that the client reconnects and authenticates again', async () => {
    await start(appModule({ options: { maxSubscriptionMs: 100, maxSubscriptions: 1 } }));
    const api = createTRPCClient<AppRouter>({
      links: [httpSubscriptionLink({ url: `${url}/trpc`, EventSource: FetchEventSource as never, eventSourceOptions: { headers: bearer('user-1') } as never })],
    });
    let completed = false;

    const subscription = api.events.secured.subscribe(endless('again'), { onComplete: () => (completed = true) });
    await vi.waitFor(() => expect(tokens.length).toBeGreaterThanOrEqual(3), { timeout: 3000 });
    // Read before `unsubscribe`, which completes it.
    expect(completed).toBe(false);
    subscription.unsubscribe();

    expect(finished.length).toBeGreaterThanOrEqual(2);
  });

  it('should check the credential and permissions of a subscription', async () => {
    await start();

    expect(await statusOf(await subscribe('events.secured', endless('none')))).toBe(401);
    expect(await statusOf(await subscribe('events.restricted', endless('none'), bearer('user-2')))).toBe(403);
    expect(finished.filter((entry) => entry.startsWith('none'))).toStrictEqual([]);
  });
});

it.each([
  [{ maxBatchSize: 0 }, 'maxBatchSize'],
  [{ maxBatchSize: -1 }, 'maxBatchSize'],
  [{ maxBatchSize: 1.5 }, 'maxBatchSize'],
  [{ maxBatchSize: Number.NaN }, 'maxBatchSize'],
  [{ maxBatchSize: Number.POSITIVE_INFINITY }, 'maxBatchSize'],
  [{ maxBatchSize: undefined as unknown as number }, 'maxBatchSize'],
  [{ maxSubscriptions: 0 }, 'maxSubscriptions'],
  [{ maxSubscriptions: Number.NaN }, 'maxSubscriptions'],
  [{ maxSubscriptions: undefined as unknown as number }, 'maxSubscriptions'],
])('should throw in forRoot with %o', (options, name) => {
  expect(() => TrpcModule.forRoot({ routers, maxBatchSize: 10, maxSubscriptions: 5, ...options })).toThrow(
    new TypeError(`TrpcModule: ${name} must be an integer > 0`),
  );
});

it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])('should throw in forRoot with maxSubscriptionMs %d', (maxSubscriptionMs) => {
  expect(() => TrpcModule.forRoot({ routers, maxBatchSize: 10, maxSubscriptions: 5, maxSubscriptionMs })).toThrow(
    new TypeError('TrpcModule: maxSubscriptionMs must be an integer from 1 to 2147483647'),
  );
});

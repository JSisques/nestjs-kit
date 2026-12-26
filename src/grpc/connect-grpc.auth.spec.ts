import 'reflect-metadata';

import { Metadata, status as GrpcStatus, type ServerDuplexStream } from '@grpc/grpc-js';
import { currentExecutionContext, Query, type IQueryBus, type IQueryHandler } from '@jsisques/ddd-kit/application';
import { UnauthenticatedException, type IAuthenticator, type IAuthorizer } from '@jsisques/ddd-kit/transport';
import { Controller, Get, Inject, Module } from '@nestjs/common';
import { GrpcMethod, GrpcStreamCall, GrpcStreamMethod, Payload } from '@nestjs/microservices';
import { map, type Observable } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AuthModule, AUTHORIZER, CurrentPrincipal, currentPrincipal, Public, RequirePermissions, type ICurrentPrincipal } from '../auth/index.js';
import { ContextModule } from '../context/index.js';
import { CqrsModule, QUERY_BUS, QueryHandler } from '../cqrs/index.js';
import { HealthModule } from '../health/index.js';
import { adapters, clientOf, create, logged, LoggerModule, notesClient, seen, type INote, type ISeen, type IStarted } from './testing.fixture.js';

/** The handlers that ran, and the tokens that were checked. */
const ran: string[] = [];
const tokens: string[] = [];

const authenticator: IAuthenticator = {
  authenticate: (token) => {
    tokens.push(token);
    if (token === 'broken') return Promise.reject(new Error('The key server is down'));
    const [userId = '', tenantId = ''] = token.split('@');
    return tenantId ? Promise.resolve({ userId, tenantId }) : Promise.reject(new UnauthenticatedException());
  },
};
const authorizer: IAuthorizer = { can: (userId) => Promise.resolve(userId === 'admin') };

class WhoQuery extends Query<string> {}

@QueryHandler(WhoQuery)
class WhoHandler implements IQueryHandler<WhoQuery> {
  execute(): Promise<string> {
    const context = currentExecutionContext();
    return Promise.resolve(`${context?.userId}@${context?.tenantId} by ${currentPrincipal()?.credential}`);
  }
}

@Controller()
class NotesController {
  constructor(@Inject(QUERY_BUS) private readonly queries: IQueryBus) {}

  @Get('notes')
  list(): string {
    return 'notes';
  }

  @GrpcMethod('Notes')
  async unary(@Payload() note: INote, @CurrentPrincipal() principal: ICurrentPrincipal): Promise<ISeen> {
    ran.push('unary');
    return { ...seen(note), inner: [await this.queries.ask(new WhoQuery()), principal.credential ?? ''] };
  }

  @Public()
  @GrpcMethod('Notes')
  open(note: INote): ISeen {
    ran.push('open');
    return seen(note);
  }

  @RequirePermissions('notes:read')
  @GrpcMethod('Notes')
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
    call.on('data', (note: INote) => call.write(seen(note)));
    call.on('end', () => call.end());
  }
}

const TOKENS = Symbol('TOKENS');

@Module({
  providers: [
    { provide: TOKENS, useValue: authenticator },
    { provide: AUTHORIZER, useValue: authorizer },
  ],
})
class IdentityModule {}

@Module({
  imports: [
    ContextModule,
    LoggerModule,
    CqrsModule.forRoot(),
    HealthModule.forRoot(),
    IdentityModule,
    AuthModule.forRoot({ credentials: { session: { authenticator: TOKENS, cookie: 'sid' }, api: { authenticator: TOKENS } } }),
  ],
  controllers: [NotesController],
  providers: [WhoHandler],
})
class AppModule {}

const withMetadata = (values: Record<string, string>): Metadata => {
  const metadata = new Metadata();
  for (const [key, value] of Object.entries(values)) metadata.set(key, value);
  return metadata;
};
const bearer = (token: string): Metadata => withMetadata({ authorization: `Bearer ${token}` });

describe.each(adapters)('connectGrpc with AuthModule on %s', (_name, adapter) => {
  let started: IStarted;
  let api: ReturnType<typeof notesClient>;

  beforeEach(async () => {
    ran.length = 0;
    tokens.length = 0;
    logged.length = 0;
    started = await create(AppModule, { adapter });
    await started.app.startAllMicroservices();
    api = notesClient(started.port);
  });

  afterEach(async () => {
    api.close();
    await started.app.close();
  });

  it.each([
    ['no credential', {}],
    ['an invalid one', { authorization: 'Bearer nobody' }],
    ['another scheme', { authorization: 'Basic ana@acme' }],
    ['a valid cookie, which is only for browsers', { cookie: 'sid=ana@acme' }],
  ])('should answer UNAUTHENTICATED to %s, before the handler of any kind of method', async (_case, values) => {
    const calls = [
      api.unary({}, withMetadata(values)),
      api.serverStream({}, withMetadata(values)),
      api.bidi(withMetadata(values)),
      api.raw(withMetadata(values)),
    ];

    const outcomes = await Promise.all(calls.map(({ done }) => done));

    expect(outcomes.map(({ status, messages }) => [status.code, messages])).toStrictEqual(calls.map(() => [GrpcStatus.UNAUTHENTICATED, []]));
    expect(ran).toStrictEqual([]);
    // Something expected, not a failure of the application.
    expect(logged).toStrictEqual([]);
  });

  it('should answer PERMISSION_DENIED without the permission, before the handler', async () => {
    const denied = await api.serverStream({}, bearer('ana@acme')).done;
    expect([denied.status.code, denied.messages, ran]).toStrictEqual([GrpcStatus.PERMISSION_DENIED, [], []]);

    const allowed = await api.serverStream({ label: 'a' }, bearer('admin@acme')).done;
    expect([allowed.status.code, allowed.messages[0]?.label]).toStrictEqual([GrpcStatus.OK, 'a']);
  });

  it('should run the handler and the buses as the user of the token, and not as what the client writes', async () => {
    const metadata = withMetadata({
      authorization: 'Bearer ana@acme',
      cookie: 'sid=admin@other',
      'x-user-id': 'admin',
      'x-tenant-id': 'other',
    });

    const { messages } = await api.unary({}, metadata).done;

    expect(messages).toMatchObject([{ userId: 'ana', tenantId: 'acme', inner: ['ana@acme by api', 'api'] }]);
    expect(tokens).toStrictEqual(['ana@acme']);
  });

  it('should let anyone call a @Public() method and the health service', async () => {
    const { status, messages } = await api.open({ label: 'a' }, withMetadata({ 'x-user-id': 'admin' })).done;
    expect([status.code, messages[0]?.label, messages[0]?.userId]).toStrictEqual([GrpcStatus.OK, 'a', undefined]);

    const { protoPath } = await import('grpc-health-check');
    const health = clientOf(protoPath, 'grpc.health.v1.Health', started.port);
    const answer = await new Promise((resolve, reject) =>
      health['Check']!({}, (error: Error | null, response: unknown) => (error ? reject(error) : resolve(response))),
    );
    health.close();
    expect(answer).toStrictEqual({ status: 'SERVING' });
    expect(tokens).toStrictEqual([]);
  });

  it('should check the credential of a stream once, when it opens', async () => {
    const stream = api.bidi(bearer('ana@acme'));
    for (const label of ['a', 'b', 'c']) stream.call.write({ label });
    stream.call.end();

    const { status, messages } = await stream.done;

    expect(status.code).toBe(GrpcStatus.OK);
    expect(messages.map(({ label, userId }) => [label, userId])).toStrictEqual([['a', 'ana'], ['b', 'ana'], ['c', 'ana']]);
    expect(tokens).toStrictEqual(['ana@acme']);
  });

  it('should hide and log the failure of an authenticator', async () => {
    const { status } = await api.unary({}, bearer('broken')).done;

    expect([status.code, status.details.includes('key server')]).toStrictEqual([GrpcStatus.INTERNAL, false]);
    expect(logged).toMatchObject([{ level: 'error', message: 'gRPC call failed' }]);
    expect(ran).toStrictEqual([]);
  });
});

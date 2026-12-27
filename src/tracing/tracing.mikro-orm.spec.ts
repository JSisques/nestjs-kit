import 'reflect-metadata';

import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';

import { Command, Query, type ICommandBus, type ICommandHandler, type IQueryBus, type IQueryHandler } from '@jsisques/ddd-kit/application';
import { defineEntity, EntityManager, MikroORM, p } from '@mikro-orm/core';
import { MikroOrmModule } from '@mikro-orm/nestjs';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { Controller, Get, Inject, Query as QueryParam, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { context, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { ContextModule } from '../context/index.js';
import { COMMAND_BUS, CommandHandler, CqrsModule, QUERY_BUS, QueryHandler } from '../cqrs/index.js';
import { ENTITY_MANAGER_MIDDLEWARE, MikroOrmPersistenceModule, UNIT_OF_WORK_MIDDLEWARE } from '../mikro-orm/index.js';
import { PrivateDataRemover, TracingModule } from './index.js';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new PrivateDataRemover(), new SimpleSpanProcessor({ exporter })] });

// The instrumentations patch what is required, and the ES module imports share it.
const instrumentations = [new HttpInstrumentation(), new PgInstrumentation({ requireParentSpan: true })];
for (const each of instrumentations) each.setTracerProvider(provider);
const require = createRequire(import.meta.url);
const { get } = require('node:http') as typeof import('node:http');
require('pg');

const Note = defineEntity({
  name: 'Note',
  properties: {
    id: p.uuid().primary(),
    title: p.string(),
    pages: p.integer(),
    pinned: p.boolean(),
    tags: p.json<string[]>(),
    file: p.blob(),
    writtenAt: p.datetime(),
  },
});

const ID = '01a2b3c4-0000-4000-8000-00000000cafe';
const TITLE = String.raw`it's my "s3cret" \ title`;

class SaveNote extends Command<void> {}

class FindNotes extends Query<number> {
  constructor(readonly title: string) {
    super();
  }
}

class FindNoteById extends Query<unknown> {
  constructor(readonly id: string) {
    super();
  }
}

@CommandHandler(SaveNote)
class SaveNoteHandler implements ICommandHandler<SaveNote> {
  constructor(@Inject(EntityManager) private readonly em: EntityManager) {}

  async execute(): Promise<void> {
    const note = { id: ID, title: TITLE, pages: 987_654, pinned: true, tags: ['s3cret'], file: Buffer.from('s3cret'), writtenAt: new Date('1999-09-09') };
    this.em.persist(this.em.create(Note, note));
  }
}

@QueryHandler(FindNotes)
class FindNotesHandler implements IQueryHandler<FindNotes> {
  constructor(@Inject(EntityManager) private readonly em: EntityManager) {}

  async execute({ title }: FindNotes): Promise<number> {
    return (await this.em.find(Note, { title }, { limit: 20 })).length;
  }
}

@QueryHandler(FindNoteById)
class FindNoteByIdHandler implements IQueryHandler<FindNoteById> {
  constructor(@Inject(EntityManager) private readonly em: EntityManager) {}

  async execute({ id }: FindNoteById): Promise<unknown> {
    return this.em.findOne(Note, { id });
  }
}

@Controller('notes')
class NotesController {
  constructor(
    @Inject(COMMAND_BUS) private readonly commands: ICommandBus,
    @Inject(QUERY_BUS) private readonly queries: IQueryBus,
  ) {}

  @Get('save')
  async save(): Promise<void> {
    await this.commands.dispatch(new SaveNote());
  }

  @Get()
  async find(@QueryParam('title') title: string): Promise<{ found: number }> {
    return { found: await this.queries.ask(new FindNotes(title)) };
  }

  @Get('one')
  async one(@QueryParam('id') id: string): Promise<unknown> {
    return this.queries.ask(new FindNoteById(id));
  }
}

let container: StartedPostgreSqlContainer;
let app: INestApplication;

beforeAll(async () => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(provider);

  container = await new PostgreSqlContainer('postgres:18-alpine').start();
  app = await NestFactory.create(
    {
      module: class AppModule {},
      imports: [
        ContextModule,
        TracingModule,
        MikroOrmModule.forRoot({ driver: PostgreSqlDriver, clientUrl: container.getConnectionUri(), entities: [Note] }),
        MikroOrmPersistenceModule.forRoot(),
        CqrsModule.forRoot({
          observability: false,
          commandMiddlewares: [UNIT_OF_WORK_MIDDLEWARE],
          queryMiddlewares: [ENTITY_MANAGER_MIDDLEWARE],
        }),
      ],
      controllers: [NotesController],
      providers: [SaveNoteHandler, FindNotesHandler, FindNoteByIdHandler],
    },
    new ExpressAdapter(),
    { logger: false },
  );
  await app.get(MikroORM).schema.create();
  await app.listen(0, '127.0.0.1');
}, 300_000);

afterAll(async () => {
  await app?.close();
  await container?.stop();
  for (const each of instrumentations) each.disable();
  await provider.shutdown();
  trace.disable();
  context.disable();
});

beforeEach(() => exporter.reset());

/** With `node:http`, so the instrumentation also makes the span of a client, with its whole URL. */
const request = async (path: string) => {
  const { port } = app.getHttpServer().address() as AddressInfo;
  const answer = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
    get({ host: '127.0.0.1', port, path }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode, body }));
    }).on('error', reject);
  });
  // The spans of the server and of the client can end after the answer.
  await vi.waitFor(() => {
    const kinds = exporter.getFinishedSpans().filter((each) => each.instrumentationScope.name.endsWith('-http')).map(({ kind }) => kind);
    expect(kinds).toHaveLength(2);
    expect(new Set(kinds)).toStrictEqual(new Set([SpanKind.SERVER, SpanKind.CLIENT]));
  });
  return answer;
};

/** All that the exporter received about the application, without the times and ids of the spans. */
const received = () =>
  JSON.stringify(exporter.getFinishedSpans().map(({ name, attributes, events, status, links }) => ({ name, attributes, events, status, links })));

const statements = () => exporter.getFinishedSpans().flatMap(({ attributes }) => attributes['db.query.text'] ?? []);

it('should export the statements of MikroORM without the values of a command or of a filter', async () => {
  expect((await request('/notes/save')).status).toBe(200);
  // MikroORM writes one more space before a string with backslashes.
  expect(statements().map((each) => String(each).replace(/ +/g, ' '))).toContain(
    'insert into "note" ("id", "title", "pages", "pinned", "tags", "file", "written_at") values (?, ?, ?, ?, ?, ?, ?)',
  );
  expect(received()).not.toMatch(/s3cret|cafe|987654|true|1999-09|733363726574/);

  exporter.reset();
  expect(await request(`/notes?title=${encodeURIComponent(TITLE)}`)).toStrictEqual({ status: 200, body: '{"found":1}' });
  expect(statements()).toStrictEqual([expect.stringMatching(/ where "\w+"\."title" = +\? limit \?$/)]);
  expect(received()).not.toMatch(/s3cret|title=/);
});

it('should export a query that PostgreSQL refuses as an error, without its message', async () => {
  expect((await request('/notes/one?id=s3cret')).status).toBe(500);

  const failed = exporter.getFinishedSpans().find(({ attributes }) => attributes['db.query.text']);
  expect(failed?.status).toStrictEqual({ code: SpanStatusCode.ERROR });
  // The code of the error stays, in the event that the instrumentation adds.
  expect(JSON.stringify(failed?.events)).toContain('22P02');
  expect(received()).not.toContain('s3cret');
});

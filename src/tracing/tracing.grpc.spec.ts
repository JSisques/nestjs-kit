import 'reflect-metadata';

import { createRequire } from 'node:module';

import { Command, Query, type ICommandBus, type ICommandHandler, type IQueryBus, type IQueryHandler } from '@jsisques/ddd-kit/application';
import { Controller, Inject, Module } from '@nestjs/common';
import { GrpcMethod, GrpcStreamMethod } from '@nestjs/microservices';
import { context, propagation, SpanKind, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { GrpcInstrumentation } from '@opentelemetry/instrumentation-grpc';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type ReadableSpan } from '@opentelemetry/sdk-trace';
import { concatMap, type Observable } from 'rxjs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContextModule } from '../context/index.js';
import { COMMAND_BUS, CommandHandler, CqrsModule, QUERY_BUS, QueryHandler } from '../cqrs/index.js';
import { adapters, barrier, create, LoggerModule, notesClient, seen, withCorrelationId, type INote, type ISeen, type IStarted } from '../grpc/testing.fixture.js';
import { TracingModule } from './index.js';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

// The instrumentation patches grpc-js when it is required, and ESM imports share the patched classes.
const instrumentation = new GrpcInstrumentation();
instrumentation.setTracerProvider(provider);
createRequire(import.meta.url)('@grpc/grpc-js');

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(provider);
});

afterAll(async () => {
  instrumentation.disable();
  await provider.shutdown();
  trace.disable();
  propagation.disable();
  context.disable();
});

/** Holds the queries until both calls of the concurrency test are inside one. */
let overlap: () => Promise<void> = () => Promise.resolve();

class SaveNote extends Command<void> {
  constructor(readonly label = '') {
    super();
  }
}

class CountNotes extends Query<number> {}

@CommandHandler(SaveNote)
class SaveNoteHandler implements ICommandHandler<SaveNote> {
  constructor(@Inject(QUERY_BUS) private readonly queries: IQueryBus) {}

  async execute(): Promise<void> {
    await this.queries.ask(new CountNotes());
  }
}

@QueryHandler(CountNotes)
class CountNotesHandler implements IQueryHandler<CountNotes> {
  async execute(): Promise<number> {
    await overlap();
    return 1;
  }
}

@Controller()
class NotesController {
  constructor(@Inject(COMMAND_BUS) private readonly commands: ICommandBus) {}

  @GrpcMethod('Notes')
  async unary(note: INote): Promise<ISeen> {
    await this.commands.dispatch(new SaveNote(note.label));
    return seen(note);
  }

  @GrpcStreamMethod('Notes')
  bidi(notes: Observable<INote>): Observable<ISeen> {
    return notes.pipe(
      concatMap(async (note) => {
        await this.commands.dispatch(new SaveNote(note.label));
        return seen(note);
      }),
    );
  }
}

@Module({
  imports: [TracingModule, ContextModule, LoggerModule, CqrsModule.forRoot()],
  controllers: [NotesController],
  providers: [SaveNoteHandler, CountNotesHandler],
})
class AppModule {}

const spans = (): ReadableSpan[] => exporter.getFinishedSpans();
const named = (name: string): ReadableSpan[] => spans().filter((each) => each.name === name);
const only = (name: string): ReadableSpan => {
  expect(named(name), name).toHaveLength(1);
  return named(name)[0]!;
};
// The client of the tests is instrumented too, and its spans have the name of those of the server.
const ofKind = (kind: SpanKind, method: string) => named(`grpc.notes.v1.Notes/${method}`).filter((each) => each.kind === kind);
const idOf = (each: ReadableSpan) => each.spanContext().spanId;
const traceOf = (each: ReadableSpan) => each.spanContext().traceId;
const parentOf = (each: ReadableSpan) => each.parentSpanContext?.spanId;

/** The spans of a call end with its status, which the client can get first. */
const exported = (count: number) => vi.waitFor(() => expect(spans()).toHaveLength(count));

describe.each(adapters)('the traces of a gRPC call on %s', (_name, adapter) => {
  let started: IStarted;
  let api: ReturnType<typeof notesClient>;

  beforeEach(async () => {
    exporter.reset();
    overlap = () => Promise.resolve();
    started = await create(AppModule, { adapter });
    await started.app.startAllMicroservices();
    api = notesClient(started.port);
  });

  afterEach(async () => {
    api.close();
    await started.app.close();
  });

  it('should continue the trace of the client, with the command and its query under the server span of a unary call', async () => {
    await api.unary({ label: 's3cret' }, withCorrelationId('s3cret-id', { authorization: 'Bearer s3cret' })).done;
    await exported(4);

    const [client] = ofKind(SpanKind.CLIENT, 'Unary');
    const [server, ...others] = ofKind(SpanKind.SERVER, 'Unary') as [ReadableSpan];
    expect(others).toStrictEqual([]);
    // Continued from the traceparent that the client sends in its metadata: the parent came over the wire.
    expect(server.parentSpanContext).toMatchObject({ spanId: idOf(client!), traceId: traceOf(client!), isRemote: true });
    expect(parentOf(only('SaveNoteHandler'))).toBe(idOf(server));
    expect(parentOf(only('CountNotesHandler'))).toBe(idOf(only('SaveNoteHandler')));
    expect(new Set(spans().map(traceOf)).size).toBe(1);
    // Neither the message nor the metadata of the client.
    expect(server.attributes).toStrictEqual({
      'rpc.system': 'grpc',
      'rpc.service': 'notes.v1.Notes',
      'rpc.method': 'Unary',
      'rpc.grpc.status_code': 0,
    });
    expect(server.events).toStrictEqual([]);
    expect(JSON.stringify(spans().map(({ name, attributes, events, status, links }) => ({ name, attributes, events, status, links })))).not.toContain(
      's3cret',
    );
  });

  it('should keep every message of a bidi call under its one server span', async () => {
    const stream = api.bidi();
    stream.call.write({ label: 'a' });
    stream.call.write({ label: 'b' });
    stream.call.end();
    await stream.done;
    await exported(6);

    const [server, ...others] = ofKind(SpanKind.SERVER, 'Bidi') as [ReadableSpan];
    expect(others).toStrictEqual([]);
    expect(server.attributes).toStrictEqual({
      'rpc.system': 'grpc',
      'rpc.service': 'notes.v1.Notes',
      'rpc.method': 'Bidi',
      'rpc.grpc.status_code': 0,
    });
    const commands = named('SaveNoteHandler');
    expect(commands.map(parentOf)).toStrictEqual([idOf(server), idOf(server)]);
    expect(named('CountNotesHandler').map(parentOf)).toStrictEqual(commands.map(idOf));
    expect(new Set(spans().map(traceOf)).size).toBe(1);
  });

  it('should give two concurrent calls a trace each', async () => {
    overlap = barrier(2);
    await Promise.all([api.unary().done, api.unary().done]);
    await exported(8);

    const servers = ofKind(SpanKind.SERVER, 'Unary');
    expect(new Set(servers.map(traceOf)).size).toBe(2);
    for (const server of servers) {
      const commands = named('SaveNoteHandler').filter((each) => parentOf(each) === idOf(server));
      expect(commands.map(traceOf)).toStrictEqual([traceOf(server)]);
      const queries = named('CountNotesHandler').filter((each) => parentOf(each) === idOf(commands[0]!));
      expect(queries.map(traceOf)).toStrictEqual([traceOf(server)]);
    }
  });
});

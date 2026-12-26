// Its own file: what TracingModule installs stays for the whole process.
import 'reflect-metadata';

import { Command, generateIntegrationEvent, type ICommandBus, type ICommandHandler, type ILogger } from '@jsisques/ddd-kit/application';
import { Inject } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { COMMAND_BUS, CommandHandler, CqrsModule } from '../cqrs/index.js';
import { LOGGER, LoggingModule } from '../logging/index.js';

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });

beforeAll(() => {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  trace.setGlobalTracerProvider(provider);
});

afterAll(async () => {
  await provider.shutdown();
  trace.disable();
  propagation.disable();
  context.disable();
});

class Ping extends Command<void> {}

it('should add no span and no log field without TracingModule, even with an SDK', async () => {
  const entries: Record<string, unknown>[] = [];

  @CommandHandler(Ping)
  class PingHandler implements ICommandHandler<Ping> {
    constructor(@Inject(LOGGER) private readonly logger: ILogger) {}

    async execute(): Promise<void> {
      this.logger.log('info', 'ping', { event: generateIntegrationEvent({ name: 'ping', occurredAt: new Date(), payload: {} }).name });
    }
  }

  const app = await Test.createTestingModule({
    imports: [
      LoggingModule.forRoot({ destination: { write: (line: string) => void entries.push(JSON.parse(line) as Record<string, unknown>) } }),
      CqrsModule.forRoot({ observability: false }),
    ],
    providers: [PingHandler],
  }).compile();
  await app.init();

  try {
    await app.get<ICommandBus>(COMMAND_BUS).dispatch(new Ping());

    expect(exporter.getFinishedSpans()).toStrictEqual([]);
    expect(Object.keys(entries[0]!)).not.toContain('trace_id');
  } finally {
    await app.close();
  }
});

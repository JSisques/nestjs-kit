import type { IntegrationEvent } from '@jsisques/ddd-kit/application';
import { context, isSpanContextValid, propagation, SpanKind, SpanStatusCode, trace, type Context } from '@opentelemetry/api';

import type { ITracing } from '../shared/tracing.js';

type TracedEvent = IntegrationEvent & { readonly traceContext?: unknown };

// The event comes from a queue, so anything can be in its trace context, and it must still be delivered.
const parentOf = ({ traceContext }: TracedEvent): Context => {
  const active = context.active();
  if (typeof traceContext !== 'object' || traceContext === null) return active;
  try {
    const parent = propagation.extract(active, traceContext);
    // Only the trace: the outbox stores no baggage, so whoever wrote to the queue put it there.
    const baggage = propagation.getBaggage(active);
    return baggage ? propagation.setBaggage(parent, baggage) : propagation.deleteBaggage(parent);
  } catch {
    // A propagator of the application may not expect what is there.
    return active;
  }
};

export const openTelemetryTracing: ITracing = {
  runInSpan(name, fn, event) {
    return trace.getTracer('@jsisques/nestjs-kit').startActiveSpan(
      name,
      { kind: event ? SpanKind.CONSUMER : SpanKind.INTERNAL },
      event ? parentOf(event) : context.active(),
      async (span) => {
        try {
          return await fn();
        } catch (error) {
          // Only the name of the error: its message and stack can hold data of the user.
          span.setStatus({ code: SpanStatusCode.ERROR });
          span.setAttribute('error.type', error instanceof Error ? error.name : '_OTHER');
          throw error;
        } finally {
          span.end();
        }
      },
    );
  },

  withTraceContext(event) {
    const traceContext: Record<string, string> = {};
    // Without the baggage, which can hold private data.
    propagation.inject(propagation.deleteBaggage(context.active()), traceContext);
    if (Object.keys(traceContext).length === 0) return event;
    // As it is stored without a trace: an event can have its own `toJSON`, which a copy loses.
    return { ...(JSON.parse(JSON.stringify(event)) as object), traceContext };
  },

  traceIds() {
    const span = trace.getActiveSpan()?.spanContext();
    return span && isSpanContextValid(span) ? { trace_id: span.traceId, span_id: span.spanId } : {};
  },
};

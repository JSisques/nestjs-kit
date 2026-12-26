import type { IntegrationEvent } from '@jsisques/ddd-kit/application';

// No import of OpenTelemetry here: only /tracing loads it, and the modules that call this work without it.
export interface ITracing {
  /** With an `event`, the span of its consumer, which continues the trace that the event carries. */
  runInSpan<T>(name: string, fn: () => Promise<T>, event?: IntegrationEvent): Promise<T>;
  /** What to store as JSON for the event. */
  withTraceContext(event: IntegrationEvent): object;
  traceIds(): { trace_id?: string; span_id?: string };
}

// One per process, as OpenTelemetry itself: an application builds its own outbox, and pino is built before the modules.
let installed: ITracing | undefined;

export const installTracing = (tracing: ITracing): void => {
  installed = tracing;
};

export const runInSpan = <T>(name: string, fn: () => Promise<T>, event?: IntegrationEvent): Promise<T> =>
  installed ? installed.runInSpan(name, fn, event) : fn();

export const withTraceContext = (event: IntegrationEvent): object => installed?.withTraceContext(event) ?? event;

export const traceIds = (): ReturnType<ITracing['traceIds']> => installed?.traceIds() ?? {};

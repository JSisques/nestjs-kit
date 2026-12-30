import type { IntegrationEvent } from '@jsisques/ddd-kit/application';

// No import of OpenTelemetry here: only /tracing loads it, and the modules that call this work without it.
export interface ITracing {
  /** With a `message`, the span of its consumer, which continues the trace that the message carries in `traceContext`. */
  runInSpan<T>(name: string, fn: () => Promise<T>, message?: object): Promise<T>;
  /** What the active trace needs to continue in another process, without the baggage, or `undefined` without a trace. */
  traceContext(): object | undefined;
  /** What to store as JSON for the event. */
  withTraceContext(event: IntegrationEvent): object;
  traceIds(): { trace_id?: string; span_id?: string };
}

// One per process, as OpenTelemetry itself: an application builds its own outbox, and pino is built before the modules.
let installed: ITracing | undefined;

export const installTracing = (tracing: ITracing): void => {
  installed = tracing;
};

export const runInSpan = <T>(name: string, fn: () => Promise<T>, message?: object): Promise<T> =>
  installed ? installed.runInSpan(name, fn, message) : fn();

export const traceContext = (): object | undefined => installed?.traceContext();

export const withTraceContext = (event: IntegrationEvent): object => installed?.withTraceContext(event) ?? event;

export const traceIds = (): ReturnType<ITracing['traceIds']> => installed?.traceIds() ?? {};

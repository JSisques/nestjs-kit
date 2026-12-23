import type { IMetricReader } from '@opentelemetry/sdk-metrics';

export const OPTIONS = Symbol('METRICS_OPTIONS');

export interface IMetricsOptions {
  /** The bearer token that Prometheus sends. Without it `/metrics` is not served, unless `allowAnonymous` is set, and without `readers` the application does not start. */
  readonly token?: string | undefined;
  /** Serves the metrics to anyone when there is no `token`. */
  readonly allowAnonymous?: boolean;
  /** `/metrics` by default. */
  readonly path?: string;
  /** Readers of OpenTelemetry that get every metric too, each with the exporter that the application wants. */
  readonly readers?: IMetricReader[] | undefined;
  /** Records the duration of every HTTP request. `true` by default. */
  readonly http?: boolean;
  /** Records the CPU time, the memory and the event loop time of the process. `true` by default. */
  readonly process?: boolean;
}

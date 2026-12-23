export const OPTIONS = Symbol('METRICS_OPTIONS');

export interface IMetricsOptions {
  /** The bearer token that Prometheus sends. Without it the application does not start, unless `allowAnonymous` is set. */
  readonly token?: string | undefined;
  /** Serves the metrics to anyone when there is no `token`. */
  readonly allowAnonymous?: boolean;
  /** `/metrics` by default. */
  readonly path?: string;
  /** Records the duration of every HTTP request. `true` by default. */
  readonly http?: boolean;
}

import type { InjectionToken } from '@nestjs/common';

export interface ICqrsOptions {
  /** Logs and measures every message. Defaults to `true`. */
  observability?: boolean;
  /** Providers of the application that wrap every `dispatch`, the first one outermost. */
  commandMiddlewares?: InjectionToken[];
  /** Providers of the application that wrap every `ask`, the first one outermost. */
  queryMiddlewares?: InjectionToken[];
  /** Providers of the application that wrap every `publish` of a batch, the first one outermost. */
  eventMiddlewares?: InjectionToken[];
}

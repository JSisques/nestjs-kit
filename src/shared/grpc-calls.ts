import type { IncomingHttpHeaders } from 'node:http';

// What /grpc asks of other modules, by token: it must load neither ioredis nor OpenTelemetry.

/** Injection token of the `IGrpcLimiter` that `RateLimitModule` provides. */
export const GRPC_LIMITER = Symbol('GRPC_LIMITER');

export interface IGrpcLimiter {
  /** Counts a call. `path` is that of its method, such as `/notes.v1.Notes/List`. Rejects over the limit, after it told the seconds to wait. */
  checkCall(
    path: string,
    request: { readonly ip?: string | undefined; readonly headers: IncomingHttpHeaders },
    setRetryAfter: (seconds: string) => void,
  ): Promise<void>;
}

/** Injection token of the `RecordGrpcCall` that `MetricsModule` provides. */
export const GRPC_RECORDER = Symbol('GRPC_RECORDER');

/** Records a call that ended. `method` is its full name, such as `notes.v1.Notes/List`, and `status` the name of its code. */
export type RecordGrpcCall = (seconds: number, method: string, status: string) => void;

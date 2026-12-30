import type { GrpcOptions } from '@nestjs/microservices';

/** The options of the gRPC transport of NestJS. The kit sets `gracefulShutdown`: the calls in progress have `gracePeriod` to finish. */
export interface IGrpcOptions extends Omit<GrpcOptions['options'], 'gracefulShutdown'> {
  /** Lets any client list the services and their messages, without credentials. Off by default. It needs `@grpc/reflection`. */
  readonly reflection?: boolean;
  /**
   * How many streams each user, or each IP address without one, can have open in one instance. Over it, a new one ends in
   * `RESOURCE_EXHAUSTED`. Only the methods that answer with a stream count. No limit by default.
   */
  readonly maxStreams?: number;
}

import type { GrpcOptions } from '@nestjs/microservices';

/** The options of the gRPC transport of NestJS. The kit sets `gracefulShutdown`: the calls in progress have `gracePeriod` to finish. */
export interface IGrpcOptions extends Omit<GrpcOptions['options'], 'gracefulShutdown'> {
  /** Lets any client list the services and their messages, without credentials. Off by default. It needs `@grpc/reflection`. */
  readonly reflection?: boolean;
}

import type { IncomingHttpHeaders } from 'node:http';

import type { ModuleRef } from '@nestjs/core';
import type { RedisOptions } from 'ioredis';

export const OPTIONS = Symbol('RATE_LIMIT_OPTIONS');

export interface IRateLimit {
  /** The requests that a client can send in one window. */
  readonly limit: number;
  /** How long a window lasts, in milliseconds. */
  readonly windowMs: number;
}

/** What Express and Fastify both give of a request. Of a gRPC call, the address of the connection and the metadata, without cookies. */
export interface IRateLimitRequest {
  readonly ip?: string | undefined;
  readonly headers: IncomingHttpHeaders;
}

export interface IRateLimitOptions extends IRateLimit {
  /**
   * Who the client is. Nothing counts by IP address, and so does an invalid credential: an
   * `UnauthenticatedException`, or an `UnauthorizedException` of NestJS.
   */
  readonly key?: (request: IRateLimitRequest, moduleRef: ModuleRef) => string | undefined | Promise<string | undefined>;
  /** The options of a Redis connection, to share the counts between instances. */
  readonly redis?: RedisOptions;
}

export function assertLimit(owner: string, { limit, windowMs }: IRateLimit): void {
  // Anything else, such as the NaN of a variable that is not set, would let every request through.
  for (const [name, value] of Object.entries({ limit, windowMs })) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`${owner}: ${name} must be an integer > 0`);
  }
}

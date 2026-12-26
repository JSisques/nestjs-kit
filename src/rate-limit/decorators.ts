import { RATE_LIMIT, type RateLimitRule } from '../shared/rate-limit.js';
import { assertLimit, type IRateLimit } from './options.js';

const setRule =
  (ruleOf: (id: string) => RateLimitRule): MethodDecorator =>
  (target, key, descriptor) => {
    Reflect.defineMetadata(RATE_LIMIT, ruleOf(`${target.constructor.name}.${String(key)}`), descriptor.value as object);
  };

/** The route, or gRPC method, has its own limit and its own count, instead of the general ones. */
export function RateLimit({ limit, windowMs }: IRateLimit): MethodDecorator {
  assertLimit('@RateLimit', { limit, windowMs });
  return setRule((id) => ({ limit, windowMs, id }));
}

/** The route, or gRPC method, is never limited, and its requests are not counted. */
export const SkipRateLimit = (): MethodDecorator => setRule(() => false);

/** The rule of a route: its own limit, or `false` for none. */
export const RATE_LIMIT = Symbol('RATE_LIMIT');

export type RateLimitRule = false | { readonly limit: number; readonly windowMs: number; readonly id: string };

// Of @nestjs/platform-fastify, which is not imported.
const FASTIFY_ROUTE_CONFIG = '__fastify_route_config__';

/**
 * Copies the rule of a handler into its Fastify route config, next to what `@RouteConfig` set. NestJS wraps
 * the handler of a path with parameters and loses its metadata, but keeps its config.
 */
export function addRateLimitToRouteConfig(handler: object): void {
  const rule = Reflect.getMetadata(RATE_LIMIT, handler) as RateLimitRule | undefined;
  if (rule === undefined) return;
  const config = Reflect.getMetadata(FASTIFY_ROUTE_CONFIG, handler) as object | undefined;
  Reflect.defineMetadata(FASTIFY_ROUTE_CONFIG, { ...config, [RATE_LIMIT]: rule }, handler);
}

/** For a route of the adapter that is never limited: call it before the route is registered. */
export function skipRateLimit<T extends object>(handler: T): T {
  Reflect.defineMetadata(RATE_LIMIT, false, handler);
  addRateLimitToRouteConfig(handler);
  return handler;
}

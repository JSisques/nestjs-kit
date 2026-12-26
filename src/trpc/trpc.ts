import type { ErrorStatusRegistry } from '@jsisques/ddd-kit/transport';
import { initTRPC } from '@trpc/server';

import { runInSpan } from '../shared/tracing.js';
import { formatError } from './format-error.js';

/** What the kit gives to each procedure of a request. */
export interface ITrpcContext {
  readonly kit: {
    /** The statuses of this application. */
    readonly errors: ErrorStatusRegistry;
    /** Authenticates the request and checks the permissions. Undefined without `AuthModule`. */
    readonly authorize: ((permissions: readonly string[]) => Promise<void>) | undefined;
    /** Counts the subscription of the request, or refuses it. */
    readonly openSubscription: () => void;
  };
}

const t = initTRPC.context<ITrpcContext>().create({
  // Never a stack, whatever NODE_ENV is.
  isDev: false,
  errorFormatter: (options) => formatError(options, options.ctx?.kit.errors),
  sse: {
    // Below the idle timeout of the usual proxies, which is often 60 seconds.
    ping: { enabled: true, intervalMs: 15_000 },
    // Three pings missed: the connection is dead, though nobody closed it.
    client: { reconnectAfterInactivityMs: 45_000 },
  },
});

/** What every procedure of `trpc` runs first. A procedure without it is not of the kit. */
export const base = t.middleware(async ({ ctx, path, type, next }) => {
  let failed: Awaited<ReturnType<typeof next>> | undefined;
  // `next` resolves with the error, which a span has to see thrown.
  const result = await runInSpan(path, async () => {
    const answer = await next();
    if (answer.ok) return answer;
    failed = answer;
    throw answer.error.cause ?? answer.error;
  }).catch((error: unknown) => {
    if (failed) return failed;
    throw error;
  });
  // Here, after the other middlewares have authenticated the request.
  if (type === 'subscription' && result.ok) ctx.kit.openSubscription();
  return result;
});

const authenticated = t.middleware(async ({ ctx, next }) => {
  await ctx.kit.authorize?.([]);
  return next();
});

const publicProcedure = t.procedure.use(base);

/** tRPC for the routers that `TrpcModule` serves: `procedure` asks for a credential, `publicProcedure` does not. */
export const trpc = {
  router: t.router,
  mergeRouters: t.mergeRouters,
  middleware: t.middleware,
  procedure: publicProcedure.use(authenticated),
  publicProcedure,
};

/** Asks for every one of these permissions, also on `publicProcedure`: `trpc.procedure.use(requirePermissions('notes.write'))`. */
export const requirePermissions = (...permissions: [string, ...string[]]) =>
  t.middleware(async ({ ctx, next }) => {
    // Fails closed.
    if (!ctx.kit.authorize) throw new Error('TrpcModule: requirePermissions needs AuthModule.');
    await ctx.kit.authorize(permissions);
    return next();
  });

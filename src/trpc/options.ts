import type { Type } from '@nestjs/common';
import type { AnyTRPCRouter, TRPCBuiltRouter, TRPCDecorateCreateRouterOptions } from '@trpc/server';

import type { trpc } from './trpc.js';

export const OPTIONS = Symbol('TRPC_OPTIONS');

type RouterClass = Type<{ readonly router: AnyTRPCRouter }>;

type RootTypes = ReturnType<typeof trpc.router<Record<never, never>>>['_def']['_config']['$types'];

/** The type of the router of `routers`, for the client: `type AppRouter = TrpcRouterOf<typeof routers>`. */
export type TrpcRouterOf<T extends Readonly<Record<string, RouterClass>>> = TRPCBuiltRouter<
  RootTypes,
  TRPCDecorateCreateRouterOptions<{ [K in keyof T]: InstanceType<T[K]>['router'] }>
>;

export interface ITrpcOptions {
  /** Classes that a module provides, each with its procedures in `router`. Each key is their namespace. */
  readonly routers: Readonly<Record<string, RouterClass>>;
  /** The calls that one request can batch. */
  readonly maxBatchSize: number;
  /** The open subscriptions of each user, or of each IP address for an anonymous client, in one instance. */
  readonly maxSubscriptions: number;
  /** How long a subscription stays open, before the client has to reconnect. 15 minutes by default. */
  readonly maxSubscriptionMs?: number;
  /** `/trpc` by default. */
  readonly path?: string;
  /** Serves the procedures to anyone without `AuthModule`. */
  readonly allowAnonymous?: boolean;
}

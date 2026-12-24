import type { ApolloDriverConfig } from '@nestjs/apollo';

// Subscriptions are out: the WebSocket server of @nestjs/apollo runs queries too, and skips the plugin of the limit.
export interface IGraphqlOptions
  extends Omit<ApolloDriverConfig, 'driver' | 'formatError' | 'autoTransformHttpErrors' | 'subscriptions' | 'installSubscriptionHandlers'> {
  /** The highest complexity an operation may have. Each field costs 1, or what its `complexity` option says. */
  readonly maxComplexity: number;
}

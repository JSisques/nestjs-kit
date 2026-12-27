import { ApolloDriver, type ApolloDriverConfig } from '@nestjs/apollo';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, ModuleRef } from '@nestjs/core';
import { GraphQLModule } from '@nestjs/graphql';

import { assertPermissionsRun } from './assert-permissions-run.js';
import { complexityLimit } from './complexity-limit.js';
import { formatErrors } from './format-errors.js';
import type { IGraphqlOptions } from './options.js';

// The types leave them out, but TypeScript lets them through in an object that is not a literal.
const REFUSED = ['driver', 'formatError', 'autoTransformHttpErrors', 'subscriptions', 'installSubscriptionHandlers'];

// Whether NestJS runs the guards of the fields of an object, and not only those of queries and mutations.
const FIELD_GUARDS = Symbol('GRAPHQL_FIELD_GUARDS');

/** `@nestjs/graphql` on Apollo, with the errors of the kit and a limit of complexity. Import `forRoot` once, in the root module. */
@Module({})
export class GraphqlModule implements OnModuleInit {
  constructor(
    @Inject(FIELD_GUARDS) private readonly fieldGuards: boolean,
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
  ) {}

  onModuleInit(): void {
    if (!this.fieldGuards) assertPermissionsRun(this.discovery);
  }

  static forRoot({ maxComplexity, ...options }: IGraphqlOptions): DynamicModule {
    // Anything else, such as the NaN of a variable that is not set, would let every query through.
    if (!Number.isFinite(maxComplexity) || maxComplexity <= 0) {
      throw new Error('GraphqlModule: maxComplexity must be a finite number > 0');
    }

    const refused = REFUSED.find((name) => (options as Record<string, unknown>)[name] !== undefined);
    if (refused) throw new Error(`GraphqlModule: ${refused} is not accepted`);

    return {
      module: GraphqlModule,
      providers: [{ provide: FIELD_GUARDS, useValue: options.fieldResolverEnhancers?.includes('guards') ?? false }],
      imports: [
        DiscoveryModule,
        GraphQLModule.forRootAsync<ApolloDriverConfig>({
          driver: ApolloDriver,
          inject: [ModuleRef],
          useFactory: (moduleRef: ModuleRef) => ({
            ...options,
            // Apollo sends it whenever NODE_ENV is not production.
            includeStacktraceInErrorResponses: options.includeStacktraceInErrorResponses ?? false,
            // Apollo waits for the open responses of the whole server, and some end in `beforeApplicationShutdown`.
            stopOnApplicationShutdown: options.stopOnApplicationShutdown ?? true,
            plugins: [...(options.plugins ?? []), complexityLimit(maxComplexity)],
            formatError: formatErrors(moduleRef),
            // The formatError above maps them; the one of NestJS would run first and hide what was thrown.
            autoTransformHttpErrors: false,
          }),
        }),
      ],
    };
  }
}

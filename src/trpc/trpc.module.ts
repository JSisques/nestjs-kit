import { Module, type DynamicModule } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';

import { OPTIONS, type ITrpcOptions } from './options.js';
import { Subscriptions } from './subscriptions.js';
import { TrpcEndpoint } from './trpc-endpoint.js';
import { adaptToFastify, trpcController } from './trpc.controller.js';

// The longest delay of `setTimeout`, which fires at once over it.
const MAX_DELAY = 2_147_483_647;

/** Serves tRPC routers that are providers. Import `forRoot` once, in the root module, next to `ContextModule`. */
@Module({})
export class TrpcModule {
  static forRoot(options: ITrpcOptions): DynamicModule {
    const { maxBatchSize, maxSubscriptions, maxSubscriptionMs } = options;
    // Anything else, such as the NaN of a variable that is not set, would remove the limit.
    for (const [name, value] of Object.entries({ maxBatchSize, maxSubscriptions })) {
      if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`TrpcModule: ${name} must be an integer > 0`);
    }
    if (maxSubscriptionMs !== undefined && !(Number.isInteger(maxSubscriptionMs) && maxSubscriptionMs > 0 && maxSubscriptionMs <= MAX_DELAY)) {
      throw new TypeError(`TrpcModule: maxSubscriptionMs must be an integer from 1 to ${MAX_DELAY}`);
    }

    const TrpcController = trpcController(options.path ?? '/trpc');
    // Before the routes are registered. As ContextModule: with @nestjs/testing the adapter comes after the providers.
    const adapt = (host: HttpAdapterHost): void => {
      host.init$.subscribe(() => {
        if (host.httpAdapter?.getType() === 'fastify') adaptToFastify(TrpcController, host.httpAdapter.getInstance());
      });
    };

    return {
      module: TrpcModule,
      controllers: [TrpcController],
      providers: [
        { provide: OPTIONS, useValue: options },
        { provide: Symbol('TRPC_ROUTES'), useFactory: adapt, inject: [HttpAdapterHost] },
        Subscriptions,
        TrpcEndpoint,
      ],
    };
  }
}

import { Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { AuthGuard } from './auth.guard.js';
import { OPTIONS, type IAuthOptions } from './options.js';

/** Asks every route, resolver and gRPC method for a credential, unless it is `@Public()`. Import `forRoot` once, in the root module, next to `ContextModule`. */
@Module({})
export class AuthModule {
  static forRoot(options: IAuthOptions): DynamicModule {
    if (Object.keys(options.credentials).length === 0) throw new Error('AuthModule: set at least one credential.');

    // The second of two credentials in one place would never be read.
    const places = new Map<string | undefined, string>();
    for (const [name, { cookie }] of Object.entries(options.credentials)) {
      const other = places.get(cookie);
      if (other !== undefined) throw new Error(`AuthModule: "${other}" and "${name}" read the same place of the request.`);
      places.set(cookie, name);
    }

    return {
      module: AuthModule,
      providers: [{ provide: OPTIONS, useValue: options }, AuthGuard, { provide: APP_GUARD, useExisting: AuthGuard }],
    };
  }
}

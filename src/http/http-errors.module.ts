import { Inject, Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';

import { ErrorStatuses } from './error-statuses.js';
import { OPTIONS, type IHttpErrorsOptions } from './options.js';
import { ProblemDetailsFilter } from './problem-details.filter.js';
import { ProblemDetailsValidationPipe } from './problem-details-validation.pipe.js';

const FEATURE_STATUSES = Symbol('FEATURE_STATUSES');

@Module({})
class HttpErrorsFeatureModule {
  constructor(@Inject(ErrorStatuses) statuses: ErrorStatuses, @Inject(FEATURE_STATUSES) declared: Readonly<Record<string, number>>) {
    statuses.add(declared);
  }
}

/** Answers every failed request with Problem Details and validates input. Import `forRoot` once, in the root module. */
@Module({})
export class HttpErrorsModule {
  static forRoot(options: IHttpErrorsOptions = {}): DynamicModule {
    const statuses = (): ErrorStatuses => {
      const declarations = new ErrorStatuses();
      declarations.add(options.statuses ?? {});
      return declarations;
    };

    return {
      module: HttpErrorsModule,
      global: true,
      providers: [
        { provide: OPTIONS, useValue: options },
        { provide: ErrorStatuses, useFactory: statuses },
        { provide: APP_FILTER, useClass: ProblemDetailsFilter },
        { provide: APP_PIPE, useClass: ProblemDetailsValidationPipe },
      ],
      exports: [ErrorStatuses],
    };
  }

  /** The statuses of the exceptions of a feature module. */
  static forFeature(statuses: Readonly<Record<string, number>>): DynamicModule {
    return { module: HttpErrorsFeatureModule, providers: [{ provide: FEATURE_STATUSES, useValue: statuses }] };
  }
}

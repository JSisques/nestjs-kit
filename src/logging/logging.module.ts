import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import type { Logger } from 'pino';

import { createPino } from './create-pino.js';
import type { ILoggingAsyncOptions, ILoggingOptions } from './logging-options.js';
import { NestPinoLogger } from './nest-pino-logger.js';
import { PinoLogger } from './pino-logger.js';

/** Injection token of the `ILogger` of ddd-kit. */
export const LOGGER = Symbol('LOGGER');

const OPTIONS = Symbol('LOGGING_OPTIONS');
const PINO = Symbol('PINO');

/** Provides the loggers of the application. Import it once, in the root module. */
@Module({})
export class LoggingModule {
  static forRoot(options: ILoggingOptions = {}): DynamicModule {
    return LoggingModule.build({ provide: OPTIONS, useValue: options });
  }

  static forRootAsync({ imports = [], inject = [], useFactory }: ILoggingAsyncOptions): DynamicModule {
    return { ...LoggingModule.build({ provide: OPTIONS, inject, useFactory }), imports };
  }

  private static build(options: Provider): DynamicModule {
    return {
      module: LoggingModule,
      global: true,
      providers: [
        options,
        { provide: PINO, inject: [OPTIONS], useFactory: createPino },
        { provide: LOGGER, inject: [PINO], useFactory: (logger: Logger) => new PinoLogger(logger) },
        { provide: NestPinoLogger, inject: [PINO], useFactory: (logger: Logger) => new NestPinoLogger(logger) },
      ],
      exports: [LOGGER, NestPinoLogger],
    };
  }
}

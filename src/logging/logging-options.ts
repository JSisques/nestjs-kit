import type { FactoryProvider, ModuleMetadata } from '@nestjs/common';
import type { DestinationStream, LevelWithSilent } from 'pino';

export interface ILoggingOptions {
  /** Lowest level written. Defaults to `info`. */
  level?: LevelWithSilent;
  /** Paths hidden besides the credential headers, in pino's redact syntax. */
  redact?: string[];
  /** Where the entries go. Defaults to standard output. */
  destination?: DestinationStream;
}

export type ILoggingAsyncOptions = Pick<ModuleMetadata, 'imports'> &
  Pick<FactoryProvider<ILoggingOptions | Promise<ILoggingOptions>>, 'inject' | 'useFactory'>;

import type { ILogger, LogLevel } from '@jsisques/ddd-kit/application';
import type { Logger } from 'pino';

import { write } from './write.js';

export class PinoLogger implements ILogger {
  constructor(private readonly logger: Logger) {}

  log(level: LogLevel, message: string, fields: Readonly<Record<string, unknown>> = {}): void {
    write(this.logger, level, message, () => fields);
  }
}

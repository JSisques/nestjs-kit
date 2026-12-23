import type { LoggerService } from '@nestjs/common';
import { pino, type Level, type Logger } from 'pino';

import { summarizeHttp } from './summarize-http.js';
import { write } from './write.js';

// How V8 starts each frame of a stack, which tells a stack from a context.
const STACK_FRAME = '\n    at ';

/** The logger of NestJS: `app.useLogger(app.get(NestPinoLogger))`. */
export class NestPinoLogger implements LoggerService {
  constructor(private readonly logger: Logger) {}

  log(message: unknown, ...params: unknown[]): void {
    this.write('info', message, params);
  }

  error(message: unknown, ...params: unknown[]): void {
    this.write('error', message, params);
  }

  warn(message: unknown, ...params: unknown[]): void {
    this.write('warn', message, params);
  }

  debug(message: unknown, ...params: unknown[]): void {
    this.write('debug', message, params);
  }

  verbose(message: unknown, ...params: unknown[]): void {
    this.write('trace', message, params);
  }

  fatal(message: unknown, ...params: unknown[]): void {
    this.write('fatal', message, params);
  }

  // NestJS passes the context last, and `error` receives the stack before it.
  private write(level: Level, message: unknown, params: unknown[]): void {
    const rest = [...params];
    const last = rest.at(-1);
    const context = typeof last === 'string' && !(level === 'error' && last.includes(STACK_FRAME)) ? (rest.pop() as string) : undefined;
    const stack = level === 'error' && typeof rest.at(-1) === 'string' ? (rest.pop() as string) : undefined;
    const base = { ...(context !== undefined && { context }), ...(stack !== undefined && { stack }) };

    for (const value of [message, ...rest.filter((param) => param !== undefined)]) {
      if (value instanceof Error) {
        write(this.logger, level, value.message, () => ({ stack: pino.stdSerializers.err(value).stack, ...base }));
      } else if (typeof value === 'object' && value !== null) {
        // The properties of a logged object become fields, so the redact paths reach them.
        write(this.logger, level, '', () => ({ ...(summarizeHttp(value) as object), ...base }));
      } else {
        write(this.logger, level, String(value), () => base);
      }
    }
  }
}

import { pino, type Level, type Logger } from 'pino';

import { summarizeHttp } from './summarize-http.js';

// Redacting copies the fields, and the copy of a Date or a URL loses its value.
function toPlain(field: unknown): unknown {
  const value = summarizeHttp(field);
  const { toJSON } = (value ?? {}) as { toJSON?: unknown };
  return typeof toJSON === 'function' ? toJSON.call(value) : value;
}

/** Writes one entry. It never throws: losing a log entry must not fail the operation being logged. */
export function write(logger: Logger, level: Level, message: string, fields: () => Readonly<Record<string, unknown>>): void {
  try {
    try {
      const entries = Object.entries(summarizeHttp(fields()) as object).map(([key, value]) => [
        key,
        value instanceof Error ? pino.stdSerializers.err(value) : toPlain(value),
      ]);
      logger[level](Object.fromEntries(entries), message);
    } catch {
      // A getter that throws, among others.
      logger[level]({ fields: '[unserializable fields]' }, message);
    }
  } catch {
    // The destination failed: there is nowhere left to report it.
  }
}

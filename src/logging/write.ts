import { pino, type Level, type Logger } from 'pino';

/** Writes one entry. It never throws: losing a log entry must not fail the operation being logged. */
export function write(logger: Logger, level: Level, message: string, fields: () => Readonly<Record<string, unknown>>): void {
  try {
    try {
      const entries = Object.entries(fields()).map(([key, value]) => [
        key,
        value instanceof Error ? pino.stdSerializers.err(value) : value,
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

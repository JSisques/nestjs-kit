import { IncomingMessage, ServerResponse } from 'node:http';

import { pino } from 'pino';

/**
 * Replaces a request or a response, of Node, Express or Fastify, with the summary of pino. The whole
 * object reaches the credentials through its socket, its parser and the other half of the exchange,
 * in more places than the redact paths can name.
 */
export function summarizeHttp(value: unknown): unknown {
  // Fastify wraps the objects of Node.
  const { raw = value } = (value ?? {}) as { raw?: unknown };
  if (raw instanceof IncomingMessage) return pino.stdSerializers.req(raw);
  if (raw instanceof ServerResponse) return pino.stdSerializers.res(raw);
  return value;
}

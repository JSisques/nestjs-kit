import { IncomingMessage, ServerResponse } from 'node:http';

import { pino } from 'pino';

// The summary of pino, without what the URL can hold in private: its query string, which Express also
// gives parsed in `query`. The `params` of Express only repeat the path.
function summarizeRequest(request: IncomingMessage) {
  const { id, method, url, headers, remoteAddress, remotePort } = pino.stdSerializers.req(request);
  // The response that a client receives is an IncomingMessage too, without a URL.
  const path = (url as string | undefined)?.split('?', 1)[0];
  return { id, method, url: path, headers, remoteAddress, remotePort };
}

/**
 * Replaces a request or a response, of Node, Express or Fastify, with a summary. The whole object
 * reaches the credentials through its socket, its parser and the other half of the exchange, in more
 * places than the redact paths can name.
 */
export function summarizeHttp(value: unknown): unknown {
  // Fastify wraps the objects of Node.
  const { raw = value } = (value ?? {}) as { raw?: unknown };
  if (raw instanceof IncomingMessage) return summarizeRequest(raw);
  if (raw instanceof ServerResponse) return pino.stdSerializers.res(raw);
  return value;
}

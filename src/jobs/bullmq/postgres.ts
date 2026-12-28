import type { EventEmitter } from 'node:events';
import { Socket } from 'node:net';

import type { ILogger } from '@jsisques/ddd-kit/application';
import { PostgresConnection } from 'bullmq';

import type { PostgresJobsBackendOptions } from '../options.js';
import { withoutCommand } from './without-command.js';

/** Not any that speaks of a connection: the error of BullMQ for a schema without migrations does too. */
const LOST_MESSAGE =
  /^(Connection terminated|Query read timeout|timeout expired|timeout exceeded when trying to connect|Client (has encountered a connection error|was closed)|There was an error establishing an SSL connection)/;

/**
 * Whether the server could not do it for now: the classes of SQLSTATE for connections, resources and interventions, the
 * code of one that takes no writes, as during a failover, the codes of Node.js, and the errors of `pg` about a
 * connection or a timeout, which have no code.
 */
export const isLost = (error: unknown): boolean => {
  const { code, message } = error as { code?: string; message?: string };
  if (code === undefined) return LOST_MESSAGE.test(message ?? '');
  return /^(08|53|57P|25006)/.test(code) || /^E[A-Z_]+$/.test(code);
};

/**
 * Logs the errors. An outage is logged once, and so is each other error while nothing has worked in between:
 * the same one comes again with every attempt.
 */
export const createReporter = (logger: ILogger) => {
  const seen = new Set<string>();
  return {
    report: (error: unknown): void => {
      const { message } = withoutCommand(error);
      const key = isLost(error) ? '' : message;
      if (seen.has(key)) return;
      seen.add(key);
      logger.log('warn', 'PostgreSQL error', { error: withoutCommand(error) });
    },
    worked: (): void => seen.clear(),
  };
};

export type Reporter = ReturnType<typeof createReporter>;

export interface IPostgresLink {
  readonly connection: PostgresConnection;
  /** Destroys its sockets and refuses new ones, so its queries reject. */
  cut(): void;
  /** Sends the end of the session and cuts. */
  close(): void;
}

/**
 * Gives the errors of the LISTEN client of BullMQ a moment later, once what came with them has been handled:
 *
 * - BullMQ has no listener for them just after it connects nor while it closes, and an error that nobody hears ends the
 *   process. In the second case it is dropped.
 * - One that came with the answer to LISTEN was handled before it. BullMQ then believed that it was listening, and did
 *   not take jobs for up to an hour.
 */
function delayListenErrors(connection: PostgresConnection): void {
  // It is private, and there is no other way to reach that client before it connects.
  const internals = connection as unknown as { pgModule?: { Client: new (...args: unknown[]) => EventEmitter } };
  if (!internals.pgModule) return;
  const { Client } = internals.pgModule;
  internals.pgModule = {
    Client: class extends Client {
      override emit(event: string, ...args: unknown[]): boolean {
        if (event !== 'error') return super.emit(event, ...args);
        setImmediate(() => {
          if (this.listenerCount('error') > 0) super.emit(event, ...args);
        });
        return true;
      }
    },
  };
}

/** A pool and its LISTEN client, which connect when they are used. */
export function openPostgres(
  { url, host, port, user, password, database, ssl, max }: PostgresJobsBackendOptions,
  schema: string,
  timeoutMs: number,
  reporter: Reporter,
): IPostgresLink {
  const sockets = new Set<Socket>();
  let isCut = false;
  const stream = (): Socket => {
    const socket = new Socket();
    if (isCut) {
      // Not by throwing: `pg` also opens connections from callbacks, where nothing would catch it.
      socket.connect = () => {
        process.nextTick(() => socket.destroy(Object.assign(new Error('The connection is closed'), { code: 'ECONNREFUSED' })));
        return socket;
      };
    } else {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    }
    return socket;
  };
  const given = Object.entries({ connectionString: url, host, port, user, password, database, ssl, max });
  const connection = new PostgresConnection({
    ...Object.fromEntries(given.filter(([, value]) => value !== undefined)),
    schema,
    query_timeout: timeoutMs,
    connectionTimeoutMillis: timeoutMs,
    stream,
  });
  const report = (error: unknown): void => {
    if (!isCut) reporter.report(error);
  };
  connection.on('error', report);
  delayListenErrors(connection);

  const { pool } = connection;
  // A client that is checked out has no listener, and BullMQ adds none for its first check: a connection lost
  // then would end the process. Its query rejects anyway.
  pool.on('connect', (client) => client.on('error', () => {}));
  const query = pool.query.bind(pool);
  // BullMQ only takes ECONNREFUSED as a lost connection, and tries again. Another error would fail a job that
  // finished well, or lose the next run of a schedule.
  pool.query = async <R>(text: string, params?: readonly unknown[]) => {
    try {
      const result = await query<R>(text, params);
      reporter.worked();
      return result;
    } catch (error) {
      if (!isLost(error)) throw error;
      report(error);
      throw Object.assign(withoutCommand(error), { code: 'ECONNREFUSED' });
    }
  };

  const cut = (): void => {
    isCut = true;
    for (const socket of sockets) socket.destroy();
  };
  return {
    connection,
    cut,
    close: () => {
      // Never awaited: it does not end without an answer, and a query sent from now on never settles.
      void connection.close().catch(() => {});
      // Once `pg` has written the end of the session.
      setImmediate(cut);
    },
  };
}

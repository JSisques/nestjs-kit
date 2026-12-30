import type { ILogger } from '@jsisques/ddd-kit/application';
import type { RedisOptions } from 'bullmq';
import { Redis, type RedisOptions as ClientOptions } from 'ioredis';

import { withoutCommand } from './without-command.js';

/**
 * Opens a connection, and gives it with the function that logs its errors. An outage is logged once:
 * ioredis emits an error on every attempt to reconnect.
 */
export const openRedis = ({ url, ...rest }: RedisOptions, own: RedisOptions, logger: ILogger) => {
  const options = { ...rest, ...own, lazyConnect: false } as ClientOptions & { replyMapping?: never };
  const client = url === undefined ? new Redis(options) : new Redis(url, options);
  let reported = false;
  const report = (error: unknown): void => {
    if (reported && client.status !== 'ready') return;
    reported = true;
    logger.log('warn', 'Redis error', { error: withoutCommand(error) });
  };
  client.on('error', report);
  client.on('ready', () => (reported = false));
  return { client, report };
};

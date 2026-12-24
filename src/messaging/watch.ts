import type { ILogger } from '@jsisques/ddd-kit/application';
import type { IRedisClient as RedisClient, Queue, Worker } from 'bullmq';

/**
 * Logs the errors of a queue or a worker, and gives its client once it is connected. An outage is
 * logged once: ioredis emits an error on every attempt to reconnect.
 */
export const watch = (
  target: Queue | Worker,
  connecting: Promise<RedisClient>,
  logger: ILogger,
): (() => RedisClient | undefined) => {
  let client: RedisClient | undefined;
  let reported = false;
  // Both declare `on` with their own events, which TypeScript cannot call on the union.
  (target as Queue).on('error', (error) => {
    if (reported && client?.status !== 'ready') return;
    reported = true;
    logger.log('warn', 'Redis error', { queue: target.name, error });
  });
  void connecting.then(
    (connected) => {
      client = connected;
      reported = false;
      connected.on('ready', () => (reported = false));
    },
    // Already emitted as an error.
    () => {},
  );
  return () => client;
};

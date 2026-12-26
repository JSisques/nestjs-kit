import type { ILogger } from '@jsisques/ddd-kit/application';
import type { RedisOptions } from 'ioredis';

import { MemoryCounter, type ICount } from './memory-counter.js';

// In one script, so that no key is left without an expiry.
const INCREMENT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  ttl = tonumber(ARGV[1])
  redis.call('PEXPIRE', KEYS[1], ttl)
end
return { count, ttl }`;

/** Fixed windows in Redis, and in memory while Redis is down. */
export async function openRedisCounter(options: RedisOptions, logger: ILogger) {
  // Only here: an application without `redis` needs no ioredis.
  const { Redis } = await import('ioredis');
  const client = new Redis({
    // No request waits for Redis to be back. The connection is dropped too: ioredis keeps each command
    // that timed out for as long as it is open.
    commandTimeout: 500,
    socketTimeout: 500,
    ...options,
    enableOfflineQueue: false,
    // What an outage interrupted is already counted in memory.
    autoResendUnfulfilledCommands: false,
    lazyConnect: false,
  } as RedisOptions & { replyMapping?: never });
  const memory = new MemoryCounter();
  let reported = false;

  // Once per outage: ioredis emits an error on every attempt to reconnect.
  const report = (error: unknown) => {
    if (reported) return;
    reported = true;
    logger.log('warn', 'Redis error', { error });
  };
  client.on('error', report);
  client.on('ready', () => (reported = false));

  const orInMemory = async (command: () => Promise<ICount>, fallback: () => ICount): Promise<ICount> => {
    if (client.status !== 'ready') return fallback();
    try {
      return await command();
    } catch (error) {
      report(error);
      return fallback();
    }
  };

  return {
    increment: (key: string, windowMs: number): Promise<ICount> =>
      orInMemory(
        async () => {
          const [count, ttlMs] = (await client.eval(INCREMENT, 1, key, windowMs)) as [number, number];
          // Not after a read, which can work while Redis takes no writes.
          reported = false;
          return { count, ttlMs };
        },
        () => memory.increment(key, windowMs),
      ),
    read: (key: string): Promise<ICount> =>
      orInMemory(
        async () => {
          const [count, ttlMs] = await Promise.all([client.get(key), client.pttl(key)]);
          // What was counted here while Redis was down, or took no writes.
          const own = memory.read(key);
          return own.count > Number(count) ? own : { count: Number(count), ttlMs };
        },
        () => memory.read(key),
      ),
    close: () => client.disconnect(),
  };
}

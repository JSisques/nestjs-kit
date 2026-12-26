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

  return {
    async increment(key: string, windowMs: number): Promise<ICount> {
      if (client.status !== 'ready') return memory.increment(key, windowMs);
      try {
        const [count, ttlMs] = (await client.eval(INCREMENT, 1, key, windowMs)) as [number, number];
        reported = false;
        return { count, ttlMs };
      } catch (error) {
        report(error);
        return memory.increment(key, windowMs);
      }
    },
    close: () => client.disconnect(),
  };
}

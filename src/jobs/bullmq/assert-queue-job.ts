import { defaultRepeatStrategy } from 'bullmq';

import type { IQueueJobOptions, IQueueJobSchedule } from '../queue-job.decorator.js';

const nextRun = ({ pattern, tz }: IQueueJobSchedule): number | undefined => {
  try {
    return pattern.trim() ? defaultRepeatStrategy(Date.now(), { pattern, ...(tz !== undefined && { tz }) }) : undefined;
  } catch {
    return undefined;
  }
};

/** Stops the start for what BullMQ would only reject later, once Redis is connected. */
export function assertQueueJob({ queue, concurrency, schedule }: IQueueJobOptions, name: string): void {
  if (!queue || queue.includes(':')) throw new Error(`${name}: the name of a queue must not be empty nor have ":"`);
  if (concurrency !== undefined && !(Number.isInteger(concurrency) && concurrency > 0)) {
    throw new Error(`${name}: concurrency must be an integer > 0`);
  }
  if (!schedule) return;
  if (!nextRun(schedule)) throw new Error(`${name}: the pattern or the time zone of its schedule is not valid`);
  const { maxSilenceMs } = schedule;
  if (maxSilenceMs !== undefined && !(Number.isFinite(maxSilenceMs) && maxSilenceMs > 0)) {
    throw new Error(`${name}: maxSilenceMs must be a finite number > 0`);
  }
}

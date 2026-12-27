import type { IJobHandler, IStandardSchemaV1, StandardOutput } from '@jsisques/ddd-kit/application';
import { SetMetadata } from '@nestjs/common';
import type { DiscoveryService } from '@nestjs/core';

export interface IQueueJobSchedule {
  /** A cron pattern, with an optional first field for the seconds. */
  readonly pattern: string;
  /** The time zone of the pattern. The one of the process by default. */
  readonly tz?: string;
  /** Readiness fails when the last run that finished well is older than this. Not watched by default. */
  readonly maxSilenceMs?: number;
}

export interface IQueueJobOptions<TSchema extends IStandardSchemaV1 = IStandardSchemaV1> {
  readonly queue: string;
  /** Checks the data. The handler gets its output. */
  readonly schema?: TSchema;
  /** The jobs that each replica runs at once. 1 by default, and always 1 in all of them with a `schedule`. */
  readonly concurrency?: number;
  readonly schedule?: IQueueJobSchedule;
}

const QUEUE_JOB = Symbol('QUEUE_JOB');

/** Marks the only handler of the jobs of a queue. */
export function QueueJob<TSchema extends IStandardSchemaV1>(
  options: IQueueJobOptions<TSchema>,
): (target: new (...args: never[]) => IJobHandler<StandardOutput<TSchema>>) => void {
  return SetMetadata(QUEUE_JOB, options);
}

type InstanceWrapper = ReturnType<DiscoveryService['getProviders']>[number];

/** The options of a provider that `@QueueJob` marks. */
export function queueJobOf(wrapper: InstanceWrapper): IQueueJobOptions | undefined {
  const type: unknown = (wrapper.instance as object | null | undefined)?.constructor;
  return typeof type === 'function' ? (Reflect.getMetadata(QUEUE_JOB, type) as IQueueJobOptions | undefined) : undefined;
}

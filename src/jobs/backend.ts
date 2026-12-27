import type { IJobRetry } from './queue-job-publisher.js';
import type { IQueueJobSchedule } from './queue-job.decorator.js';

/** A job as the backend gives it. */
export interface IJobDelivery {
  /** The id that the backend has, which may not be a UUID. */
  readonly id: string;
  readonly name: string;
  readonly data: unknown;
  /** 1 in the first run. */
  readonly attempt: number;
}

/** The handler of a queue, with everything that does not depend on the backend. */
export interface IRunnableJob {
  readonly queue: string;
  readonly concurrency: number;
  readonly schedule: IQueueJobSchedule | undefined;
  /** Rejects when the run fails. An `InvalidJobDataException` must not be tried again. */
  run(delivery: IJobDelivery): Promise<void>;
  /** The process that ran the job stopped in the middle. */
  onStalled(id: string): void;
  /** The job failed for good without a run. */
  onAbandoned(id: string, error: Error): void;
}

export interface IScheduleDates {
  /** When the schedule was first stored, in milliseconds. */
  readonly since: number;
  /** When a run last finished well. */
  readonly finished: number | undefined;
}

/**
 * What runs the jobs and stores them. Its errors never have credentials nor the data of a job.
 * Internal until a second one proves it.
 */
export interface IJobsBackend {
  isValidSchedule(schedule: IQueueJobSchedule): boolean;
  /** Fails at once without a connection, and in a limited time without an answer. */
  publish(target: { prefix: string; queue: string; name: string }, job: { id: string; data: unknown }, retry: IJobRetry): Promise<void>;
  /** Rejects, as `publish` does, when it does not work. */
  check(): Promise<void>;
  scheduleDates(queue: string): Promise<IScheduleDates>;
  /** Starts the jobs in the background, once there is a connection. */
  start(jobs: readonly IRunnableJob[]): void;
  /** Takes no more jobs, and waits for the running ones. It can still publish. */
  stop(): Promise<void>;
  close(): void;
}

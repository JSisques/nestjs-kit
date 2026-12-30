import type { ILogger } from '@jsisques/ddd-kit/application';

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
  /** The one that `publish` got, to continue its trace. Without it, the run starts another one. */
  readonly traceContext?: string | undefined;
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

/** The options of the module that a backend needs to run the jobs. */
export interface IJobsSettings {
  /** The namespace of the queues of this application. */
  readonly prefix: string;
  readonly retry: IJobRetry;
  /** The finished jobs that each queue keeps. */
  readonly keep: { readonly completed: number; readonly failed: number };
  readonly shutdownTimeoutMs: number;
  readonly logger: ILogger;
}

export interface IScheduleDates {
  /** When the schedule was first stored, in milliseconds. */
  readonly since: number;
  /** When a run last finished well. */
  readonly finished: number | undefined;
}

/**
 * What runs the jobs and stores them. An application can give its own to `backend`.
 *
 * The errors of its methods and of its logs must have neither credentials nor the data of a job.
 */
export interface IJobsBackend {
  /**
   * Throws, with the reason, for a job that it cannot run, such as one with a `schedule` that is not valid or that it
   * does not support. The application does not start. Called for each job, before `start`.
   */
  assertJob(job: IRunnableJob): void;
  /**
   * Resolves once the job is stored. It fails at once without a connection, and in a limited time without an answer:
   * a request waits for it. A job with an id that it still keeps in that queue is not added again.
   * `prefix` can be the one of another application.
   * `traceContext` has to be in each delivery of the job. It is not private.
   */
  publish(
    target: { prefix: string; queue: string; name: string },
    job: { id: string; data: unknown; traceContext?: string | undefined },
    retry: IJobRetry,
  ): Promise<void>;
  /** For the readiness of the application: rejects, as soon as `publish` does, when it does not work. */
  check(): Promise<void>;
  /** For a schedule with `maxSilenceMs`. Every replica gets the same dates, and a restart does not lose them. */
  scheduleDates(target: { prefix: string; queue: string }): Promise<IScheduleDates>;
  /**
   * Starts the jobs in the background, once there is a connection: it neither waits nor throws. Called once, and only
   * when there are jobs.
   *
   * - One replica runs each job, and up to `concurrency` at once. The job of a process that died runs again.
   * - A job that fails is tried again as its `retry` says, or the one of `settings` when it comes from a schedule. One
   *   that rejects with `InvalidJobDataException` is not.
   * - Each run of a schedule is enqueued once, and never overlaps with another one, in all the replicas.
   */
  start(jobs: readonly IRunnableJob[], settings: IJobsSettings): void;
  /**
   * Takes no more jobs, waits for the running ones without a limit, and then up to `shutdownTimeoutMs` to store how
   * they ended. It can still publish. Called also without `start`.
   */
  stop(): Promise<void>;
  /** Ends every connection, without waiting. The last call. */
  close(): void;
}

import { setTimeout as sleep } from 'node:timers/promises';

import { InvalidJobDataException } from '@jsisques/ddd-kit/application';
import { defaultRepeatStrategy, UnrecoverableError, type Job, type Queue, type WorkerOptions } from 'bullmq';

import type { IJobsSettings, IRunnableJob } from './backend.js';
import type { IQueueJobSchedule } from './queue-job.decorator.js';

/** The wait before a job whose start failed is started again. */
const START_RETRY_MS = 1_000;

const toRepeat = ({ pattern, tz }: IQueueJobSchedule) => ({ pattern, ...(tz !== undefined && { tz }) });

/** Throws what BullMQ would only reject later, once it is connected. */
export function assertSchedule({ schedule }: IRunnableJob): void {
  if (!schedule) return;
  try {
    if (schedule.pattern.trim() !== '' && defaultRepeatStrategy(Date.now(), toRepeat(schedule))) return;
  } catch {
    // The error below says more than the one of the parser.
  }
  throw new Error('the pattern or the time zone of its schedule is not valid');
}

/** Where BullMQ keeps the trace of a job. */
export const telemetryOf = (traceContext: string | undefined) => (traceContext === undefined ? {} : { telemetry: { metadata: traceContext } });

/** For the failed job. Only the paths: the messages of a schema can have values. */
function reasonOf({ message, issues }: InvalidJobDataException): string {
  const fields = issues.flatMap(({ path }) => (path?.length ? [path.map((part) => String(typeof part === 'object' ? part.key : part)).join('.')] : []));
  return fields.length > 0 ? `${message}: ${fields.join(', ')}` : message;
}

/** What is used of a queue of any backend. */
export interface IJobQueue {
  on(event: 'error', listener: (error: Error) => void): unknown;
  setGlobalConcurrency(concurrency: number): Promise<unknown>;
  upsertJobScheduler(...args: Parameters<Queue['upsertJobScheduler']>): Promise<unknown>;
  close(): Promise<void>;
}

/** What is used of a worker of any backend. */
export interface IJobWorker {
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'stalled', listener: (id: string) => void): unknown;
  on(event: 'failed', listener: (job: Job | undefined, error: Error) => void): unknown;
  waitUntilReady(): Promise<unknown>;
  run(): Promise<void>;
  close(force?: boolean): Promise<void>;
}

/** The connection of one job, and what is created with it. */
export interface IJobLink {
  /** Resolves once the job can start. It can reject, and be called again. */
  ready(): Promise<void>;
  createQueue(name: string): IJobQueue;
  createWorker(name: string, processor: (delivery: Job) => Promise<void>, options: Omit<WorkerOptions, 'connection' | 'prefix'>): IJobWorker;
  /** Stores when the schedule was first seen, unless it is stored already. */
  storeFirstSeen(queue: string): Promise<unknown>;
  /** A run of a schedule ended well, and BullMQ has not completed its job yet. */
  ran?(queue: string): Promise<unknown>;
}

/** What differs between the backends to run the jobs. */
export interface IWorkersDriver {
  link(job: IRunnableJob): IJobLink;
  report(error: unknown): void;
  /** Whether it is worth waiting for the server in the shutdown. */
  isAnswering(): boolean;
  /** Ends the connections of the jobs, without waiting for the server. */
  cut(): void;
}

/** Runs the jobs with BullMQ, each queue with its own worker. */
export class JobWorkers {
  private readonly workers = new Set<IJobWorker>();
  private readonly running = new Set<Promise<void>>();
  private readonly stopping = new AbortController();

  constructor(
    private readonly driver: IWorkersDriver,
    private readonly settings: IJobsSettings,
  ) {}

  start(jobs: readonly IRunnableJob[]): void {
    for (const job of jobs) void this.startJob(this.driver.link(job), job);
  }

  async stop(): Promise<void> {
    this.stopping.abort();
    const { shutdownTimeoutMs } = this.settings;
    const closed = Promise.allSettled([...this.workers].map((worker) => worker.close())).then(() => true);
    for (;;) {
      while (this.running.size > 0) await Promise.allSettled(this.running);
      // BullMQ still has to tell the server how they ended, and waits for it without a limit. Such a job is delivered again.
      if (!this.driver.isAnswering()) break;
      const ended = await Promise.race([closed, sleep(shutdownTimeoutMs, false, { ref: false })]);
      // The server may have been giving a job when the shutdown began.
      if (ended || this.running.size === 0) break;
    }
    this.driver.cut();
  }

  // The shutdown closes connections that are in use.
  private report(error: unknown): void {
    if (!this.stopping.signal.aborted) this.driver.report(error);
  }

  private async startJob(link: IJobLink, job: IRunnableJob): Promise<void> {
    const { signal } = this.stopping;
    while (!signal.aborted) {
      try {
        await link.ready();
        if (!signal.aborted) await this.schedule(link, job);
        if (!signal.aborted) await this.work(link, job);
        return;
      } catch (error) {
        this.report(error);
        // Rejects when the shutdown aborts it.
        await sleep(START_RETRY_MS, undefined, { signal }).catch(() => {});
      }
    }
  }

  private async schedule(link: IJobLink, { queue: name, schedule }: IRunnableJob): Promise<void> {
    if (!schedule) return;
    const { retry } = this.settings;
    const queue = link.createQueue(name);
    queue.on('error', (error) => this.report(error));
    try {
      // Stored in the server, so a slow run does not overlap in any replica.
      await queue.setGlobalConcurrency(1);
      await queue.upsertJobScheduler(name, toRepeat(schedule), { name, opts: { ...retry } });
      await link.storeFirstSeen(name);
    } finally {
      // It only removes its listeners: the connection is shared.
      await queue.close();
    }
  }

  private async work(link: IJobLink, job: IRunnableJob): Promise<void> {
    const { keep } = this.settings;
    const process = (delivery: Job): Promise<void> => {
      const run = this.run(link, job, delivery);
      this.running.add(run);
      return run.finally(() => this.running.delete(run));
    };
    const worker = link.createWorker(job.queue, process, {
      concurrency: job.concurrency,
      removeOnComplete: { count: keep.completed },
      removeOnFail: { count: keep.failed },
      autorun: false,
    });
    worker.on('error', (error) => this.report(error));
    worker.on('stalled', (id) => job.onStalled(id));
    // BullMQ fails a job that stalls too many times without running it.
    worker.on('failed', (failed, error) => {
      if (failed?.deferredFailure) job.onAbandoned(failed.id!, error);
    });
    this.workers.add(worker);
    try {
      await worker.waitUntilReady();
    } catch (error) {
      this.workers.delete(worker);
      void worker.close(true);
      throw error;
    }
    void worker.run().catch((error: unknown) => this.report(error));
  }

  private async run(link: IJobLink, job: IRunnableJob, { id, name, data, attemptsMade, opts }: Job): Promise<void> {
    try {
      await job.run({ id: id!, name, data, attempt: attemptsMade + 1, traceContext: opts.telemetry?.metadata });
    } catch (error) {
      // A retry would not fix the data.
      throw error instanceof InvalidJobDataException ? new UnrecoverableError(reasonOf(error)) : error;
    }
    // Also without `maxSilenceMs`, so the date is not an old one when it is added.
    // Not awaited, so BullMQ completes the job right away.
    if (job.schedule) link.ran?.(job.queue).catch((error: unknown) => this.report(error));
  }
}

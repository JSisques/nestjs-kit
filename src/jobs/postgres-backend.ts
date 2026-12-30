import { setTimeout as sleep } from 'node:timers/promises';

import type { ILogger } from '@jsisques/ddd-kit/application';
import { PostgresQueueBackend, Queue, Worker, type PostgresConnection } from 'bullmq';

import type { IJobsBackend, IJobsSettings, IRunnableJob, IScheduleDates } from './backend.js';
import { assertSchedule, JobWorkers, telemetryOf, type IJobLink, type IWorkersDriver } from './bullmq-workers.js';
import type { PostgresJobsBackendOptions } from './options.js';
import type { IJobRetry } from './queue-job-publisher.js';
import { createReporter, isLost, openPostgres, type IPostgresLink, type Reporter } from './postgres.js';
import { withoutCommand } from './without-command.js';

/** The time that PostgreSQL has to answer who cannot wait: a publisher or a health check. */
const ANSWER_TIMEOUT_MS = 2_000;

/** More than any query of BullMQ needs, and a silent server is noticed before the lock of a job ends. */
const WORKER_TIMEOUT_MS = 10_000;

/** The wait before the connection of the publisher is tried again. */
const RECONNECT_MS = 500;

/** The wait before BullMQ asks again for jobs, or to finish one, after an outage. */
const RUN_RETRY_MS = 1_000;

/** The longest wait of a worker without asking for jobs, in seconds: the one that BullMQ has with Redis. */
const MAX_WAIT_S = 10;

type BackendOptions = ConstructorParameters<typeof PostgresQueueBackend>[2];

/** Unless it is stored already. */
const storeFirstSeen = (connection: PostgresConnection, queue: string) =>
  connection.pool.query("INSERT INTO meta (queue, field, value) VALUES ($1, 'kit:since', $2) ON CONFLICT (queue, field) DO NOTHING", [
    queue,
    String(Date.now()),
  ]);

/**
 * BullMQ waits for up to an hour here, and trusts that PostgreSQL announces each job. After an outage it may not hear of
 * one, nor of the next run of a schedule.
 */
class WorkerQueueBackend extends PostgresQueueBackend {
  override get maximumBlockTimeout(): number {
    return MAX_WAIT_S;
  }
}

/** Stores when the run finished before the job, so there is never a completion without its date. */
class ScheduledQueueBackend extends WorkerQueueBackend {
  override async moveToCompleted(...args: Parameters<PostgresQueueBackend['moveToCompleted']>) {
    // Both are tried again after an outage.
    await this.setQueueMeta({ 'kit:finished': Date.now() });
    return super.moveToCompleted(...args);
  }
}

/** The connection of one job. Its LISTEN client is its own, because only the owner of a connection recovers it. */
function jobLink(options: PostgresJobsBackendOptions, schema: string, scheduled: boolean, reporter: Reporter) {
  let link: IPostgresLink | undefined;
  const connection = () => link!.connection;
  const Backend = scheduled ? ScheduledQueueBackend : WorkerQueueBackend;
  return {
    cut: () => link?.cut(),
    ready: async () => {
      // A worker that failed to start has closed it.
      if (link && !link.connection.isClosing) return;
      // It may wait for an answer, and `cut` only reaches the new one.
      link?.close();
      link = openPostgres(options, schema, WORKER_TIMEOUT_MS, reporter);
      try {
        await connection().waitUntilReady();
      } catch (error) {
        // A connection remembers that it failed, for ever.
        link.close();
        throw error;
      }
      reporter.worked();
    },
    createQueue: (name: string) =>
      new Queue(name, { connection: {} }, (queue, opts) => new PostgresQueueBackend(connection(), queue, opts as unknown as BackendOptions, false)),
    createWorker: (name, processor, workerOptions) =>
      new Worker(
        name,
        processor,
        { ...workerOptions, connection: {}, runRetryDelay: RUN_RETRY_MS },
        (queue, opts) => new Backend(connection(), queue, opts as unknown as BackendOptions, true, queue),
      ),
    storeFirstSeen: (queue: string) => storeFirstSeen(connection(), queue),
  } satisfies IJobLink & { cut(): void };
}

/** Runs the jobs with BullMQ on PostgreSQL, where the prefix is the schema of the queues. */
export class PostgresJobsBackend implements IJobsBackend {
  /** One connection for each schema that it publishes to, which never waits. */
  private readonly links = new Map<string, { link: IPostgresLink; ready: Promise<PostgresConnection> }>();
  /** The queues that it publishes to, by schema and name. */
  private readonly queues = new Map<string, Queue>();
  /** The connection of the schema of this application, once it is ready. */
  private own: PostgresConnection | undefined;
  /** Whether it is being tried in the background. */
  private isConnecting = true;
  private workers: JobWorkers | undefined;
  private readonly closed = new AbortController();
  /** One for each schema: that another one works does not mean that this one does. */
  private readonly reporters = new Map<string, Reporter>();

  constructor(
    private readonly options: PostgresJobsBackendOptions,
    private readonly prefix: string,
    private readonly logger: ILogger,
  ) {
    // Opened here, so a missing `pg` stops the start.
    void this.connectOwn(this.connect(prefix));
  }

  assertJob(job: IRunnableJob): void {
    assertSchedule(job);
  }

  async publish(
    { prefix, queue, name }: { prefix: string; queue: string; name: string },
    { id, data, traceContext }: { id: string; data: unknown; traceContext?: string | undefined },
    retry: IJobRetry,
  ): Promise<void> {
    const add = async () => {
      const connection = await this.connectionOf(prefix);
      await this.queueOf(connection, prefix, queue).add(name, data, { ...retry, jobId: id, ...telemetryOf(traceContext) });
    };
    await this.answer(add());
  }

  async check(): Promise<void> {
    // It also fails when the schema has lost its tables.
    await this.answer(this.connectionOf(this.prefix).then(({ pool }) => pool.query('SELECT 1 FROM migration LIMIT 1')));
  }

  async scheduleDates({ prefix, queue }: { prefix: string; queue: string }): Promise<IScheduleDates> {
    const read = async (): Promise<IScheduleDates> => {
      const connection = await this.connectionOf(prefix);
      const { rows } = await connection.pool.query<{ field: string; value: string }>(
        "SELECT field, value FROM meta WHERE queue = $1 AND field IN ('kit:since', 'kit:finished')",
        [queue],
      );
      const dates = new Map(rows.map(({ field, value }) => [field, Number(value)]));
      const since = dates.get('kit:since');
      if (since !== undefined) return { since, finished: dates.get('kit:finished') };
      // Its job has not started yet, or the queue was removed, and the schedule with it.
      await storeFirstSeen(connection, queue);
      return { since: Date.now(), finished: undefined };
    };
    return this.answer(read());
  }

  start(jobs: readonly IRunnableJob[], settings: IJobsSettings): void {
    const links: ReturnType<typeof jobLink>[] = [];
    const reporter = this.reporterOf(settings.prefix);
    const driver: IWorkersDriver = {
      link: ({ schedule }) => {
        const link = jobLink(this.options, settings.prefix, schedule !== undefined, reporter);
        links.push(link);
        return link;
      },
      report: reporter.report,
      // Nothing says so without asking: the shutdown timeout limits the wait.
      isAnswering: () => true,
      cut: () => {
        for (const link of links) link.cut();
      },
    };
    this.workers = new JobWorkers(driver, settings);
    this.workers.start(jobs);
  }

  async stop(): Promise<void> {
    await this.workers?.stop();
  }

  close(): void {
    this.closed.abort();
    for (const { link } of this.links.values()) link.close();
  }

  /**
   * Until the outage ends. With another error, such as a schema without migrations, it would go on for ever in an
   * application that only publishes to others: whoever needs the connection tries it again.
   */
  private async connectOwn(first: Promise<PostgresConnection>): Promise<void> {
    const { signal } = this.closed;
    for (let attempt = first; ; attempt = this.connect(this.prefix)) {
      try {
        this.own = await attempt;
        return;
      } catch (error) {
        if (signal.aborted) return;
        this.reporterOf(this.prefix).report(error);
        if (!isLost(error)) {
          this.isConnecting = false;
          return;
        }
      }
      // Rejects when `close` aborts it.
      await sleep(RECONNECT_MS, undefined, { signal }).catch(() => {});
      if (signal.aborted) return;
    }
  }

  /** The connection of a schema once it is ready. One that fails is created again the next time. */
  private connect(schema: string): Promise<PostgresConnection> {
    let entry = this.links.get(schema);
    if (!entry) {
      const reporter = this.reporterOf(schema);
      const link = openPostgres(this.options, schema, ANSWER_TIMEOUT_MS, reporter);
      const ready = link.connection.waitUntilReady().then(
        () => {
          reporter.worked();
          return link.connection;
        },
        (error: unknown) => {
          this.links.delete(schema);
          link.close();
          throw error;
        },
      );
      entry = { link, ready };
      this.links.set(schema, entry);
    }
    return entry.ready;
  }

  /** The one of this application fails at once while it is tried in the background. Another one is opened when it is needed. */
  private async connectionOf(prefix: string): Promise<PostgresConnection> {
    const isOwn = prefix === this.prefix;
    if (this.closed.signal.aborted || (isOwn && !this.own && this.isConnecting)) throw new Error('PostgreSQL is not connected');
    if (!isOwn) return this.connect(prefix);
    return (this.own ??= await this.connect(prefix));
  }

  private reporterOf(schema: string): Reporter {
    let reporter = this.reporters.get(schema);
    if (!reporter) {
      reporter = createReporter(this.logger);
      this.reporters.set(schema, reporter);
    }
    return reporter;
  }

  /** Fails in a limited time, also when several queries are needed. */
  private async answer<T>(work: Promise<T>): Promise<T> {
    const timer = new AbortController();
    const late = sleep(ANSWER_TIMEOUT_MS, undefined, { signal: timer.signal }).then(() => {
      throw new Error('PostgreSQL did not answer in time');
    });
    try {
      return await Promise.race([work, late]);
    } catch (error) {
      throw withoutCommand(error);
    } finally {
      timer.abort();
    }
  }

  private queueOf(connection: PostgresConnection, schema: string, name: string): Queue {
    const key = `${schema}:${name}`;
    let queue = this.queues.get(key);
    if (!queue) {
      queue = new Queue(name, { connection: {} }, (queueName, opts) => new PostgresQueueBackend(connection, queueName, opts as unknown as BackendOptions, false)) as unknown as Queue;
      // `add` rejects with it, and the connection logs its own.
      queue.on('error', () => {});
      this.queues.set(key, queue);
    }
    return queue;
  }
}

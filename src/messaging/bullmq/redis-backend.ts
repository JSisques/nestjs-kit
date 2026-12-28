import type { IntegrationEvent, ILogger } from '@jsisques/ddd-kit/application';
import { ConnectionClosedError, Queue, UnrecoverableError, Worker, type IRedisClient as RedisClient, type Job, type RedisOptions } from 'bullmq';

import { BrokenMessageError, type IMessageDelivery, type IMessagingBackend } from '../backend.js';
import { watch } from './watch.js';

// A job is delivered again for as long as its handler rejects: a billion attempts, 5 s apart. Failed ones are kept.
const JOB = { attempts: 1_000_000_000, backoff: { type: 'fixed', delay: 5_000 }, removeOnComplete: true };

/**
 * Resolves once the client is not connected. BullMQ and ioredis keep what they are doing until Redis
 * is back, for which a shutdown must not wait.
 */
const lost = (client: RedisClient): Promise<void> =>
  new Promise((resolve) => {
    if (client.status === 'ready') client.once('close', () => resolve());
    else resolve();
  });

interface IOpenQueue {
  readonly queue: Queue;
  readonly client: () => RedisClient | undefined;
}

interface IOpenWorker {
  readonly worker: Worker;
  readonly client: () => RedisClient | undefined;
  readonly blockingClient: () => RedisClient | undefined;
}

/** Carries the events with BullMQ on Redis. */
export class RedisMessagingBackend implements IMessagingBackend {
  private readonly queues: IOpenQueue[] = [];
  /** The publications in progress, with what rejects each one. */
  private readonly sending = new Map<Promise<void>, (reason: Error) => void>();
  private readonly jobs = new Set<Promise<void>>();
  private worker: IOpenWorker | undefined;
  /** Rejects the wait of the worker for new jobs. */
  private stopWaiting: ((reason: Error) => void) | undefined;

  constructor(
    private readonly connection: RedisOptions,
    private readonly logger: ILogger,
  ) {}

  open(names: readonly string[]): (event: IntegrationEvent) => Promise<void> {
    for (const name of names) {
      const queue = new Queue(name, { connection: this.connection, defaultJobOptions: JOB });
      this.queues.push({ queue, client: watch(queue, queue.getBackend().client, this.logger) });
    }
    return (event) => this.send(event);
  }

  consume(queue: string, concurrency: number, handle: (delivery: IMessageDelivery) => Promise<void>): void {
    const worker = new Worker(
      queue,
      (job) => {
        const running = this.run(job, handle);
        this.jobs.add(running);
        return running.finally(() => this.jobs.delete(running));
      },
      // BullMQ would take the first job with the main connection alone, and `closeWorker` could not finish it.
      { connection: this.connection, concurrency, autorun: false },
    );
    const backend = worker.getBackend();
    const waitForJob = backend.waitForJob.bind(backend);
    backend.waitForJob = (timeout) =>
      new Promise((resolve, reject) => {
        this.stopWaiting = reject;
        waitForJob(timeout).then(resolve, reject);
      });
    let blocking: RedisClient | undefined;
    void (backend.blockingClient as Promise<RedisClient> | undefined)?.then(
      (client) => (blocking = client),
      () => {},
    );
    this.worker = { worker, client: watch(worker, backend.client, this.logger), blockingClient: () => blocking };
    void worker.waitUntilReady().then(
      () => worker.run().catch((error: Error) => worker.emit('error', error)),
      // Already emitted as an error.
      () => {},
    );
  }

  async close(): Promise<void> {
    // A queue that never connected holds its publication for ever. Closing it rejects it.
    await Promise.all(this.queues.filter(({ client }) => !client()).map(({ queue }) => queue.close()));
    const connected = this.queues.flatMap(({ client }) => client() ?? []);
    const sent = Promise.allSettled(this.sending.keys());
    await Promise.all([Promise.race([sent, ...connected.map(lost)]), this.closeWorker()]);
    await Promise.all(this.queues.map((open) => this.closeQueue(open)));
    // ioredis may never settle what it was sending.
    for (const abandon of this.sending.values()) abandon(new Error('MessagingModule is closing'));
  }

  private send(event: IntegrationEvent): Promise<void> {
    let abandon!: (reason: Error) => void;
    const sending = new Promise<void>((resolve, reject) => {
      abandon = reject;
      // One that fails ends the publication: `close` must not wait for the others, which may never settle.
      Promise.all(this.queues.map(({ queue }) => queue.add(event.name, event))).then(() => resolve(), reject);
    });
    this.sending.set(sending, abandon);
    return sending.finally(() => this.sending.delete(sending));
  }

  private async run({ id, data }: Job, handle: (delivery: IMessageDelivery) => Promise<void>): Promise<void> {
    try {
      await handle({ id, data });
    } catch (error) {
      throw error instanceof BrokenMessageError ? new UnrecoverableError(error.message) : error;
    }
  }

  /** Waits for the running jobs. BullMQ also waits for Redis, which is not done when it is down. */
  private async closeWorker(): Promise<void> {
    if (!this.worker) return;
    const { worker, client, blockingClient } = this.worker;
    const connected = client();
    const blocking = blockingClient();
    // It takes no jobs without both, and `close` would wait for the one that is missing.
    if (!connected || !blocking) {
      await Promise.allSettled(this.jobs);
      await worker.close(true);
      return;
    }

    // In a TLS handshake the disconnection emits an error before its end. BullMQ rejects with it, and
    // `close` would skip the running jobs. The second call waits for the end.
    const backend = worker.getBackend();
    const disconnect = backend.disconnectBlocking.bind(backend);
    backend.disconnectBlocking = (wait) => disconnect(wait).catch(() => disconnect(wait));

    const closed = worker.close();
    // ioredis may never settle it once the blocking connection was lost, and `close` waits for it.
    // Not before the connection ends: Redis may be giving the notice of a job, which would be lost.
    const stop = () => this.stopWaiting?.(new ConnectionClosedError());
    if (blocking.status === 'end') stop();
    else blocking.once('end', stop);
    // BullMQ would open it again on its own, and `close` would wait for it.
    blocking.connect = () => Promise.reject(new ConnectionClosedError());
    await Promise.race([closed, lost(connected).then(() => Promise.allSettled(this.jobs))]);
    // Stops the attempts to reconnect.
    if (connected.status !== 'ready') {
      connected.disconnect();
      blocking.disconnect();
    }
  }

  private async closeQueue({ queue, client }: IOpenQueue): Promise<void> {
    const connected = client();
    // Without a connection, `close` would wait for one.
    if (connected && connected.status !== 'ready') connected.disconnect();
    else await queue.close();
  }
}

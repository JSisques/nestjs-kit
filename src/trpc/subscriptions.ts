import type { ServerResponse } from 'node:http';

import { HttpException, Inject, ServiceUnavailableException, type BeforeApplicationShutdown } from '@nestjs/common';

import { OPTIONS, type ITrpcOptions } from './options.js';

// What a client that has stopped reading gets to take the end of its stream.
const GRACE_MS = 1000;

/** The client has no place left. One that a dead connection holds is free again after `maxSubscriptionMs`. */
export class TooManySubscriptionsException extends HttpException {
  constructor() {
    super('Too many subscriptions', 429);
  }
}

/** The application is shutting down: the client connects again, to another instance. */
export class ShuttingDownException extends ServiceUnavailableException {}

/** The subscriptions that are open in this instance. */
export class Subscriptions implements BeforeApplicationShutdown {
  private readonly counts = new Map<string, number>();
  private readonly aborts = new Set<() => void>();
  private stopping = false;

  constructor(@Inject(OPTIONS) private readonly options: ITrpcOptions) {}

  /** Counts one of `client` until `response` closes, and ends it with `abort` when its time is up. */
  open(client: string, response: ServerResponse, abort: () => void): void {
    // Its connection ends with it: an idle one would delay the shutdown.
    response.shouldKeepAlive = false;
    if (this.stopping) throw new ShuttingDownException();
    // The client left while it was being authenticated: `close` will not fire again.
    if (response.destroyed) return;
    const count = this.counts.get(client) ?? 0;
    if (count >= this.options.maxSubscriptions) throw new TooManySubscriptionsException();
    this.counts.set(client, count + 1);
    let timer: NodeJS.Timeout;
    const end = () => {
      clearTimeout(timer);
      timer = setTimeout(() => response.destroy(), GRACE_MS);
      abort();
    };
    timer = setTimeout(end, this.options.maxSubscriptionMs ?? 15 * 60_000);
    this.aborts.add(end);
    response.once('close', () => {
      clearTimeout(timer);
      this.aborts.delete(end);
      const left = this.counts.get(client)! - 1;
      if (left > 0) this.counts.set(client, left);
      else this.counts.delete(client);
    });
  }

  // Before the server closes, which waits for the open responses.
  beforeApplicationShutdown(): void {
    this.stopping = true;
    for (const end of this.aborts) end();
  }
}

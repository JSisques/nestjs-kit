import type { ServerResponse } from 'node:http';

import { HttpException, Inject, ServiceUnavailableException, type BeforeApplicationShutdown } from '@nestjs/common';

import { OPTIONS, type ITrpcOptions } from './options.js';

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
    if (this.stopping) throw new ServiceUnavailableException();
    // The client left while it was being authenticated: `close` will not fire again.
    if (response.destroyed) return;
    const count = this.counts.get(client) ?? 0;
    if (count >= this.options.maxSubscriptions) throw new HttpException('Too many subscriptions', 429);
    this.counts.set(client, count + 1);
    this.aborts.add(abort);
    const timer = setTimeout(abort, this.options.maxSubscriptionMs ?? 15 * 60_000);
    response.once('close', () => {
      clearTimeout(timer);
      this.aborts.delete(abort);
      const left = this.counts.get(client)! - 1;
      if (left > 0) this.counts.set(client, left);
      else this.counts.delete(client);
    });
  }

  // Before the server closes, which waits for the open responses.
  beforeApplicationShutdown(): void {
    this.stopping = true;
    for (const abort of this.aborts) abort();
  }
}

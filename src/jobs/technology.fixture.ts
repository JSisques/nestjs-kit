import Module from 'node:module';

import type { Queue } from 'bullmq';
import { vi } from 'vitest';

import type { IJobsOptions } from './index.js';

export const PASSWORD = 'the-secret-of-the-tests';

export type Backend = IJobsOptions['backend'];

/** What the suite of the module needs to know about a technology. */
export interface ITechnology {
  readonly name: string;
  /** The message of the log of its errors. */
  readonly logError: string;
  /** How its URL begins. */
  readonly scheme: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  server(): { readonly host: string; readonly port: number };
  direct(): Backend;
  /** The options to connect through a proxy that listens on this port. */
  through(port: number): Backend;
  wrongPassword(backend: Backend): Backend;
  /** A queue as another application sees it. */
  openQueue(name: string, prefix: string): Queue;
  /** A replica takes the job and dies. With `tooOften`, the job cannot stall again. */
  takeAndDie(queue: string, id: string, tooOften?: boolean): Promise<void>;
  hasSince(queue: string): Promise<boolean>;
  /** As if a run of the schedule had been stored long ago. */
  setDates(queue: string, since: number, finished: number): Promise<void>;
}

/** The one that the spec file chooses, before it loads the suite. */
export let technology: ITechnology;

/** `missing` is the library of the other one, which nothing of the spec file can load: as if it were not installed. */
export function useTechnology(chosen: ITechnology, missing: string): void {
  technology = chosen;
  const fail = (): never => {
    throw Object.assign(new Error(`Cannot find module '${missing}'`), { code: 'MODULE_NOT_FOUND' });
  };
  // For the kit, whose imports Vitest resolves, and for BullMQ, which Node.js loads.
  vi.doMock(missing, fail);
  const loader = Module as unknown as { _resolveFilename(request: string, ...rest: unknown[]): string };
  const resolve = loader._resolveFilename.bind(loader);
  loader._resolveFilename = (request, ...rest) => (request === missing ? fail() : resolve(request, ...rest));
}

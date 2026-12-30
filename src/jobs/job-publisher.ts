import { JobNotPublishedException, type IStandardSchemaV1, type StandardOutput } from '@jsisques/ddd-kit/application';

import { traceContext } from '../shared/tracing.js';
import type { IJobsBackend } from './backend.js';
import type { IResolvedJobsOptions } from './options.js';
import type { IJobRetry, IQueueJobContract, IQueueJobPublisher } from './queue-job-publisher.js';

/** Enqueues jobs, and fails when the backend cannot confirm that one is in its queue. */
export class JobPublisher implements IQueueJobPublisher {
  constructor(
    private readonly backend: Pick<IJobsBackend, 'publish'>,
    private readonly options: Pick<IResolvedJobsOptions, 'prefix' | 'retry'>,
  ) {}

  async publish<TSchema extends IStandardSchemaV1>(
    { prefix = this.options.prefix, queue, name }: IQueueJobContract<TSchema>,
    { id, data }: { readonly id: string; readonly data: StandardOutput<TSchema> },
    retry?: Partial<IJobRetry>,
  ): Promise<void> {
    const trace = traceContext();
    const job = { id, data, ...(trace && { traceContext: JSON.stringify(trace) }) };
    try {
      await this.backend.publish({ prefix, queue, name }, job, { ...this.options.retry, ...retry });
    } catch (error) {
      throw new JobNotPublishedException(name, error);
    }
  }
}

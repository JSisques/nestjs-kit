import type { IJobContract, IJobPublisher, IStandardSchemaV1, StandardOutput } from '@jsisques/ddd-kit/application';

/** How a failed job is tried again. */
export interface IJobRetry {
  /** The runs of a job, with the first one. */
  readonly attempts: number;
  /** The wait before each retry, in milliseconds. */
  readonly backoff: { readonly type: 'exponential' | 'fixed'; readonly delay: number };
}

/** The contract of a job of another application, which has its own prefix. */
export interface IQueueJobContract<TSchema extends IStandardSchemaV1 = IStandardSchemaV1> extends IJobContract<TSchema> {
  /** The `prefix` of the application that runs the job. The one of this application by default. */
  readonly prefix?: string;
}

export interface IQueueJobPublisher extends IJobPublisher {
  /** `retry` changes the retries of this job. */
  publish<TSchema extends IStandardSchemaV1>(
    contract: IQueueJobContract<TSchema>,
    job: { readonly id: string; readonly data: StandardOutput<TSchema> },
    retry?: Partial<IJobRetry>,
  ): Promise<void>;
}

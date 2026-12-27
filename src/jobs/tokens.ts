/** Injection token of the publisher of jobs: the `IJobPublisher` of ddd-kit, or `IQueueJobPublisher` to change its retries. */
export const JOB_PUBLISHER = Symbol('JOB_PUBLISHER');

/** What runs the jobs. */
export const BACKEND = Symbol('JOBS_BACKEND');

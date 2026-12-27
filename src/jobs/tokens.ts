/** Injection token of the publisher of jobs: the `IJobPublisher` of ddd-kit, or `IQueueJobPublisher` to change its retries. */
export const JOB_PUBLISHER = Symbol('JOB_PUBLISHER');

/** The connection that never waits for Redis, for what has to answer at once. */
export const REDIS = Symbol('JOBS_REDIS');

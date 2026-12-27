import { generateUuidV5, UuidValueObject } from '@jsisques/ddd-kit/domain';

// Never change it: a job that is delivered again would get another id.
const NAMESPACE = '6f0d6f0e-3c0b-4c55-9d0a-6a1c5d0f7b21';

/** The UUID of a job, the same each time it is delivered. A scheduled one has an id that is not a UUID. */
export function jobUuid(queue: string, jobId: string): string {
  try {
    return new UuidValueObject(jobId).value;
  } catch {
    return generateUuidV5(`${queue}:${jobId}`, NAMESPACE);
  }
}

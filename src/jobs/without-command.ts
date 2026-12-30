/**
 * An error with only its message. A client adds the command to its errors, or a detail, which can hold the password
 * or the data of a job.
 */
export const withoutCommand = (error: unknown): Error => {
  const { message, code } = error as { message?: string; code?: string };
  // The error of a host with several addresses has no message.
  return new Error(message || code || String(error));
};

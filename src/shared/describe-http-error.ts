import { ApplicationException } from '@jsisques/ddd-kit/application';
import { ErrorStatusRegistry, toProblemDetails, type IProblemDetails, type IToProblemDetailsOptions } from '@jsisques/ddd-kit/transport';
import { HttpStatus } from '@nestjs/common';

// Gives an error of NestJS or of the HTTP layer the shape that toProblemDetails reads.
export class HttpStatusError extends ApplicationException {
  constructor(code: string, message: string) {
    super(code, message);
  }
}

/** The problem of a status of HTTP: its name as code, and the messages as errors below 500. */
export function describeHttpError(
  status: number,
  message: string,
  messages: unknown,
  options: Omit<IToProblemDetailsOptions, 'registry'>,
): IProblemDetails {
  const code = HttpStatus[status] ?? `HTTP_${status}`;
  // A registry of its own: the application may declare the same code with another status.
  const registry = new ErrorStatusRegistry({ [code]: status });
  const problem = toProblemDetails(new HttpStatusError(code, message), { ...options, registry });
  if (status >= 500 || !Array.isArray(messages)) return problem;
  return { ...problem, errors: messages.map((detail) => ({ detail: String(detail) })) };
}

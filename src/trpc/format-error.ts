import { ErrorStatusRegistry } from '@jsisques/ddd-kit/transport';
import { toTRPCError, trpcErrorFormatter, type ITRPCErrorShape, type ITRPCProblem } from '@jsisques/ddd-kit/trpc';
import { HttpException } from '@nestjs/common';
import { TRPCError, type TRPCDefaultErrorShape } from '@trpc/server';
import { TRPC_ERROR_CODES_BY_KEY } from '@trpc/server/rpc';

import { describeHttpError, HttpStatusError } from '../shared/describe-http-error.js';
import { TooManySubscriptionsException } from './subscriptions.js';

/** What was thrown: tRPC wraps it, with its message. A `TRPCError` thrown on purpose is itself. */
export const unwrap = (error: TRPCError): unknown => {
  const { code, cause, message } = error;
  const wraps = (code === 'INTERNAL_SERVER_ERROR' || code === 'BAD_REQUEST') && message === cause?.message;
  return wraps ? cause : error;
};

/** The error that a client gets, with the codes and statuses of the kit. */
export function toClientError(error: TRPCError, registry = new ErrorStatusRegistry()): { error: TRPCError; problem: ITRPCProblem } {
  const cause = unwrap(error);
  const status = cause instanceof HttpException ? cause.getStatus() : 0;
  if (!(cause instanceof HttpException) || status < 400 || status > 599) {
    const mapped = toTRPCError(error, registry) as TRPCError & { problem: ITRPCProblem };
    return { error: mapped, problem: mapped.problem };
  }
  // As in the filters and in GraphQL.
  const body = cause.getResponse();
  const messages = typeof body === 'object' ? (body as { message?: unknown }).message : undefined;
  const { code, detail, errors } = describeHttpError(status, cause.message, messages, {});
  const mapped = toTRPCError(new HttpStatusError(code, detail ?? cause.message), new ErrorStatusRegistry({ [code]: status }));
  return { error: mapped, problem: { code, status, ...(errors ? { errors: errors as NonNullable<ITRPCProblem['errors']> } : {}) } };
}

export function formatError(
  { error, shape }: { readonly error: TRPCError; readonly shape: TRPCDefaultErrorShape },
  registry = new ErrorStatusRegistry(),
): ITRPCErrorShape {
  const mapped = toClientError(error, registry);
  const formatted = trpcErrorFormatter(registry)({ error: mapped.error, shape });
  const data = { ...formatted.data, problem: mapped.problem };
  // The client of tRPC reads this number to know whether to try again, and it stops with that of a 429.
  if (unwrap(error) instanceof TooManySubscriptionsException) return { ...formatted, code: TRPC_ERROR_CODES_BY_KEY.SERVICE_UNAVAILABLE, data };
  return { ...formatted, data };
}

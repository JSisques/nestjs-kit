import { currentExecutionContext, type ILogger } from '@jsisques/ddd-kit/application';
import { ConsoleLogger } from '@jsisques/ddd-kit/infrastructure';
import { ErrorStatusRegistry } from '@jsisques/ddd-kit/transport';
import { toGraphQLError } from '@jsisques/ddd-kit/graphql';
import { ApolloServerErrorCode } from '@apollo/server/errors';
import { HttpException } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import { GraphQLError, type GraphQLFormattedError } from 'graphql';

import { ErrorStatuses } from '../http/error-statuses.js';
import { LOGGER } from '../logging/logger.token.js';
import { describeHttpError } from '../shared/describe-http-error.js';
import { findProvider } from '../shared/find-provider.js';

/** What was thrown: graphql-js and Apollo wrap it in one `GraphQLError` or more. */
export const unwrap = (error: unknown): unknown =>
  error instanceof GraphQLError && error.originalError ? unwrap(error.originalError) : error;

/** The `formatError` of Apollo: the codes and statuses of the kit, without internals from 500 on. */
export function formatErrors(moduleRef: ModuleRef) {
  return (formatted: GraphQLFormattedError, error: unknown): GraphQLFormattedError => {
    const cause = unwrap(error);
    // It wraps nothing. With a code, it is a syntax or validation error, the limit, or one thrown on purpose. Without
    // one, Apollo gives it this code: it can be a value that graphql-js could not serialize, with the value in its message.
    const unexpected = formatted.extensions?.['code'] === ApolloServerErrorCode.INTERNAL_SERVER_ERROR;
    if (cause instanceof GraphQLError && !unexpected) return formatted;

    let message: string;
    let extensions: Record<string, unknown>;
    const httpStatus = cause instanceof HttpException ? cause.getStatus() : 0;
    if (cause instanceof HttpException && httpStatus >= 400 && httpStatus <= 599) {
      const body = cause.getResponse();
      const messages = typeof body === 'object' ? (body as { message?: unknown }).message : undefined;
      const { detail, code, errors } = describeHttpError(httpStatus, cause.message, messages, {});
      message = detail ?? cause.message;
      extensions = { code, status: httpStatus, ...(errors ? { errors } : {}) };
    } else {
      // Looked up per error: when the driver is built, the providers may not be there yet.
      const registry = findProvider<ErrorStatuses>(moduleRef, ErrorStatuses)?.registry ?? new ErrorStatusRegistry();
      ({ message, extensions } = toGraphQLError(cause instanceof GraphQLError ? new Error(cause.message) : error, registry));
    }

    const { code, status } = extensions as { code: string; status: number };
    if (status >= 500) {
      const logger = findProvider<ILogger>(moduleRef, LOGGER) ?? new ConsoleLogger();
      const correlationId = currentExecutionContext()?.correlationId;
      logger.log('error', 'GraphQL request failed', {
        error: cause,
        code,
        status,
        ...(formatted.path ? { path: formatted.path } : {}),
        ...(correlationId ? { correlationId } : {}),
      });
    }
    // Apollo adds it when the application asks for it.
    const stacktrace = formatted.extensions?.['stacktrace'];
    return { ...formatted, message, extensions: { ...extensions, ...(stacktrace ? { stacktrace } : {}) } };
  };
}

import { ApplicationException, currentExecutionContext, type ILogger } from '@jsisques/ddd-kit/application';
import { ConsoleLogger } from '@jsisques/ddd-kit/infrastructure';
import {
  ErrorStatusRegistry,
  PROBLEM_JSON_MEDIA_TYPE,
  toProblemDetails,
  type IProblemDetails,
  type IToProblemDetailsOptions,
} from '@jsisques/ddd-kit/transport';
import { Catch, HttpException, HttpStatus, Inject, type ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter, ModuleRef } from '@nestjs/core';

import { LOGGER } from '../logging/logger.token.js';
import { findProvider } from '../shared/find-provider.js';
import { ErrorStatuses } from './error-statuses.js';
import { OPTIONS, type IHttpErrorsOptions } from './options.js';

// Gives an error of NestJS or of the HTTP layer the shape that toProblemDetails reads.
class HttpStatusError extends ApplicationException {
  constructor(code: string, message: string) {
    super(code, message);
  }
}

function describeHttpError(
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

/** Writes every exception of an HTTP request as Problem Details; the rest it leaves to NestJS. */
@Catch()
export class ProblemDetailsFilter extends BaseExceptionFilter {
  constructor(
    @Inject(ErrorStatuses) private readonly statuses: ErrorStatuses,
    @Inject(OPTIONS) private readonly options: IHttpErrorsOptions,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
  ) {
    super();
  }

  override catch(exception: unknown, host: ArgumentsHost): void {
    // Returning nothing leaves the exception to the default handler of the transport. BaseExceptionFilter
    // would write an HTTP response to an argument that is not one.
    if (host.getType() !== 'http') return;

    const adapter = this.httpAdapterHost?.httpAdapter;
    const response: unknown = host.getArgByIndex(1);
    if (!adapter || adapter.isHeadersSent(response)) return super.catch(exception, host);

    const request: unknown = host.getArgByIndex(0);
    // Without the query string, which can hold private data.
    const [path = ''] = (adapter.getRequestUrl(request) as string).split('?', 1);
    const problem = this.describe(exception, path);
    if (!problem) return super.catch(exception, host);

    adapter.setHeader(response, 'Content-Type', PROBLEM_JSON_MEDIA_TYPE);
    adapter.reply(response, problem, problem.status);

    const { code, status } = problem;
    if (status < 500) return;
    const logger = findProvider<ILogger>(this.moduleRef, LOGGER) ?? new ConsoleLogger();
    // The loggers of the application may add it themselves; the ConsoleLogger does not.
    const correlationId = currentExecutionContext()?.correlationId;
    logger.log('error', 'Request failed', {
      error: exception,
      code,
      status,
      method: adapter.getRequestMethod(request) as string,
      path,
      ...(correlationId ? { correlationId } : {}),
    });
  }

  private describe(exception: unknown, instance: string): IProblemDetails | undefined {
    const { typeFor } = this.options;
    const options = { instance, ...(typeFor ? { typeFor } : {}) };

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status < 400 || status > 599) return undefined;
      const body = exception.getResponse();
      const messages = typeof body === 'object' ? (body as { message?: unknown }).message : undefined;
      return describeHttpError(status, exception.message, messages, options);
    }
    if (this.isHttpError(exception) && exception.statusCode >= 400 && exception.statusCode < 500) {
      return describeHttpError(exception.statusCode, this.getHttpErrorMessage(exception), undefined, options);
    }
    return toProblemDetails(exception, { ...options, registry: this.statuses.registry });
  }
}

import { Metadata, status as GrpcStatus } from '@grpc/grpc-js';
import { currentExecutionContext, type ILogger } from '@jsisques/ddd-kit/application';
import { GRPC_STATUS_DETAILS_KEY, toGrpcError } from '@jsisques/ddd-kit/grpc';
import { ConsoleLogger } from '@jsisques/ddd-kit/infrastructure';
import { ErrorStatusRegistry, toProblemDetails } from '@jsisques/ddd-kit/transport';
import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import { FORBIDDEN_MESSAGE } from '@nestjs/core/guards/constants.js';
import { RpcException } from '@nestjs/microservices';
import { throwError, type Observable } from 'rxjs';

import { ErrorStatuses } from '../http/error-statuses.js';
import { LOGGER } from '../logging/logger.token.js';
import { describeHttpError, HttpStatusError } from '../shared/describe-http-error.js';
import { findProvider } from '../shared/find-provider.js';

interface IGrpcStatus {
  readonly code: number;
  readonly details: string;
  readonly metadata?: Metadata;
}

// An unexpected failure, also when it is an RpcException, which often carries the text of another error.
const UNEXPECTED: ReadonlySet<number> = new Set([GrpcStatus.UNKNOWN, GrpcStatus.INTERNAL, GrpcStatus.DATA_LOSS]);

/** Ends a failed call with the status of ddd-kit, and logs the unexpected failures. */
@Catch()
export class GrpcErrorsFilter implements ExceptionFilter {
  constructor(private readonly moduleRef: ModuleRef) {}

  catch(exception: unknown, host: ArgumentsHost): Observable<never> {
    const status = this.toStatus(exception, host);
    return throwError(() => status);
  }

  private toStatus(exception: unknown, host: ArgumentsHost): IGrpcStatus {
    const chosen = chosenStatus(exception);
    if (chosen) return chosen;

    let registry = findProvider<ErrorStatuses>(this.moduleRef, ErrorStatuses)?.registry ?? new ErrorStatusRegistry();
    let error = exception;
    const http = httpStatus(exception);
    if (http) {
      error = http.error;
      registry = http.registry;
    }

    const { code, details, statusDetails } = toGrpcError(error, registry);
    if (toProblemDetails(error, { registry }).status >= 500) this.log(exception, code, host);
    const metadata = new Metadata();
    metadata.set(GRPC_STATUS_DETAILS_KEY, statusDetails);
    return { code, details, metadata };
  }

  private log(error: unknown, code: number, host: ArgumentsHost): void {
    const logger = findProvider<ILogger>(this.moduleRef, LOGGER) ?? new ConsoleLogger();
    logger.log('error', 'gRPC call failed', {
      error,
      code: GrpcStatus[code],
      method: methodOf(host),
      correlationId: currentExecutionContext()?.correlationId,
    });
  }
}

/** The status of an `RpcException` thrown on purpose, unless it is one that hides what happened. */
function chosenStatus(exception: unknown): IGrpcStatus | undefined {
  if (!(exception instanceof RpcException)) return undefined;
  const error = exception.getError();
  if (typeof error === 'string') return undefined;
  const { code, details, message, metadata } = error as { code?: unknown; details?: unknown; message?: unknown; metadata?: unknown };
  if (typeof code !== 'number' || code === GrpcStatus.OK || GrpcStatus[code] === undefined || UNEXPECTED.has(code)) return undefined;
  const text = [details, message].find((value) => typeof value === 'string') ?? '';
  return { code, details: text, ...(metadata instanceof Metadata ? { metadata } : {}) };
}

/** An error of NestJS as one that ddd-kit maps, with a registry for its status, as in the other transports. */
function httpStatus(exception: unknown): { error: HttpStatusError; registry: ErrorStatusRegistry } | undefined {
  let status = 0;
  let messages: unknown;
  // What NestJS throws when a guard answers false.
  if (exception instanceof RpcException && exception.getError() === FORBIDDEN_MESSAGE) {
    status = 403;
  } else if (exception instanceof HttpException) {
    status = exception.getStatus();
    const body = exception.getResponse();
    messages = typeof body === 'object' ? (body as { message?: unknown }).message : undefined;
  }
  if (status < 400 || status > 599) return undefined;

  const { code, detail, errors } = describeHttpError(status, (exception as Error).message, messages, {});
  // The status has one text, so it has to say what the list of a ValidationPipe does.
  const text = errors?.map((issue) => issue.detail).join('; ') ?? detail ?? '';
  return { error: new HttpStatusError(code, text), registry: new ErrorStatusRegistry({ [code]: status }) };
}

// The call is the last argument of a handler, but the first one of a @GrpcStreamCall.
function methodOf(host: ArgumentsHost): string | undefined {
  const call = host.getArgs<unknown[]>().find((arg) => typeof (arg as { getPath?: unknown } | null)?.getPath === 'function');
  return (call as { getPath(): string } | undefined)?.getPath();
}

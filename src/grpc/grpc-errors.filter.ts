import { Metadata, status as GrpcStatus } from '@grpc/grpc-js';
import { GRPC_STATUS_DETAILS_KEY, toGrpcError } from '@jsisques/ddd-kit/grpc';
import { ErrorStatusRegistry, toProblemDetails } from '@jsisques/ddd-kit/transport';
import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import { FORBIDDEN_MESSAGE } from '@nestjs/core/guards/constants.js';
import { RpcException } from '@nestjs/microservices';
import { throwError, type Observable } from 'rxjs';

import { ErrorStatuses } from '../http/error-statuses.js';
import { describeHttpError, HttpStatusError } from '../shared/describe-http-error.js';
import { findProvider } from '../shared/find-provider.js';
import { logFailure, UNEXPECTED } from './log-failure.js';

interface IGrpcStatus {
  readonly code: number;
  readonly details: string;
  readonly metadata?: Metadata;
}

/** Ends a failed call with the status of ddd-kit, and logs the unexpected failures. */
@Catch()
export class GrpcErrorsFilter implements ExceptionFilter {
  constructor(private readonly moduleRef: ModuleRef) {}

  catch(exception: unknown, host: ArgumentsHost): Observable<never> {
    const status = chosenStatus(exception) ?? statusOf(this.moduleRef, exception, methodOf(host));
    return throwError(() => status);
  }
}

/** The status of ddd-kit for a failed call of `method`. Logs the failure when nobody expected it. */
export function statusOf(moduleRef: ModuleRef, exception: unknown, method: string | undefined): Required<IGrpcStatus> {
  let registry = findProvider<ErrorStatuses>(moduleRef, ErrorStatuses)?.registry ?? new ErrorStatusRegistry();
  let error = exception;
  const http = httpStatus(exception);
  if (http) {
    error = http.error;
    registry = http.registry;
  }

  const { code, details, statusDetails } = toGrpcError(error, registry);
  if (toProblemDetails(error, { registry }).status >= 500) logFailure(moduleRef, exception, code, method);
  const metadata = new Metadata();
  metadata.set(GRPC_STATUS_DETAILS_KEY, statusDetails);
  return { code, details, metadata };
}

/** The status of an `RpcException` thrown on purpose, unless it is one that hides what happened. */
function chosenStatus(exception: unknown): IGrpcStatus | undefined {
  if (!(exception instanceof RpcException)) return undefined;
  const error = exception.getError();
  // The error of another service has a code too, and its text is not for this client.
  if (typeof error !== 'object' || error === null || error instanceof Error) return undefined;
  const { code, details, message, metadata } = error as { code?: unknown; details?: unknown; message?: unknown; metadata?: unknown };
  if (typeof code !== 'number' || code === GrpcStatus.OK || GrpcStatus[code] === undefined || UNEXPECTED.has(code)) return undefined;
  const text = details ?? message ?? '';
  return { code, details: Array.isArray(text) ? text.join('; ') : String(text), ...(metadata instanceof Metadata ? { metadata } : {}) };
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

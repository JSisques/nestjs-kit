import { status as GrpcStatus } from '@grpc/grpc-js';
import { currentExecutionContext, type ILogger } from '@jsisques/ddd-kit/application';
import { ConsoleLogger } from '@jsisques/ddd-kit/infrastructure';
import type { ModuleRef } from '@nestjs/core';

import { LOGGER } from '../logging/logger.token.js';
import { findProvider } from '../shared/find-provider.js';

/** The codes of a failure that nobody chose, whose text is not for the client. */
export const UNEXPECTED: ReadonlySet<number> = new Set([GrpcStatus.UNKNOWN, GrpcStatus.INTERNAL, GrpcStatus.DATA_LOSS]);

export function logFailure(moduleRef: ModuleRef, error: unknown, code: number, method: string | undefined): void {
  const logger = findProvider<ILogger>(moduleRef, LOGGER) ?? new ConsoleLogger();
  logger.log('error', 'gRPC call failed', {
    error,
    code: GrpcStatus[code],
    method,
    correlationId: currentExecutionContext()?.correlationId,
  });
}

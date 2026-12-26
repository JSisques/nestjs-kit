import type { INestApplicationContext, InjectionToken } from '@nestjs/common';
import { UnknownElementException } from '@nestjs/core/errors/exceptions/unknown-element.exception.js';

/** The provider of `token` in any module of the application, not only in the global ones, if there is one. */
export function findProvider<T>(moduleRef: Pick<INestApplicationContext, 'get'>, token: InjectionToken): T | undefined {
  try {
    return moduleRef.get<T, T>(token as string | symbol, { strict: false });
  } catch (error) {
    if (error instanceof UnknownElementException) return undefined;
    throw error;
  }
}

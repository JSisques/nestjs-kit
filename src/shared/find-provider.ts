import type { InjectionToken } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import { UnknownElementException } from '@nestjs/core/errors/exceptions/unknown-element.exception.js';

/** The provider of `token` in any module of the application, not only in the global ones, if there is one. */
export function findProvider<T>(moduleRef: ModuleRef, token: InjectionToken): T | undefined {
  try {
    return moduleRef.get<T, T>(token as string | symbol, { strict: false });
  } catch (error) {
    if (error instanceof UnknownElementException) return undefined;
    throw error;
  }
}

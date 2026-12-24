import { createParamDecorator, SetMetadata } from '@nestjs/common';

import { currentPrincipal } from '../context/request-message.js';

export const PERMISSIONS = Symbol('PERMISSIONS');

/** Requires every one of these permissions, besides those of other uses on the same route or its controller. */
export const RequirePermissions =
  (...permissions: [string, ...string[]]): ClassDecorator & MethodDecorator =>
  (target: object, _key?: string | symbol, descriptor?: PropertyDescriptor) => {
    const route = (descriptor?.value ?? target) as object;
    // SetMetadata alone would replace those of a decorator below.
    const previous = (Reflect.getMetadata(PERMISSIONS, route) ?? []) as string[];
    SetMetadata(PERMISSIONS, [...previous, ...permissions])(route as never);
  };

/** The principal of the request, an `ICurrentPrincipal`. Undefined in a public route. */
export const CurrentPrincipal = createParamDecorator(() => currentPrincipal());

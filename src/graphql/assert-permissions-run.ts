import { MetadataScanner, type DiscoveryService } from '@nestjs/core';
import { RESOLVER_PROPERTY_METADATA } from '@nestjs/graphql/dist/graphql.constants.js';

import { PERMISSIONS } from '../shared/permissions.js';

/** Refuses the fields with `@RequirePermissions`. For when the guards of the fields are off, so nobody would check them. */
export function assertPermissionsRun(discovery: DiscoveryService): void {
  const scanner = new MetadataScanner();
  for (const { instance } of discovery.getProviders()) {
    if (typeof instance !== 'object' || instance === null) continue;
    const prototype = Object.getPrototypeOf(instance) as Record<string, object> | null;
    if (!prototype) continue;
    const type = prototype.constructor;

    for (const name of scanner.getAllMethodNames(prototype)) {
      const method = prototype[name] as object;
      if (!Reflect.getMetadata(RESOLVER_PROPERTY_METADATA, method)) continue;
      if (Reflect.getMetadata(PERMISSIONS, method) || Reflect.getMetadata(PERMISSIONS, type)) {
        throw new Error(
          `GraphqlModule: ${type.name}.${name} is a field with @RequirePermissions, which NestJS ignores. Set fieldResolverEnhancers: ['guards'].`,
        );
      }
    }
  }
}

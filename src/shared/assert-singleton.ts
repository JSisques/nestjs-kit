import type { DiscoveryService } from '@nestjs/core';

export type InstanceWrapper = ReturnType<DiscoveryService['getProviders']>[number];

/** Stops the start when a discovered provider is not one instance for the whole application. */
export function assertSingleton(wrapper: InstanceWrapper, name: string, role: string, rule: string): void {
  const reason = !wrapper.isDependencyTreeStatic()
    ? 'request-scoped, directly or through a dependency'
    : wrapper.isTransient && 'transient';
  if (reason) throw new Error(`${name} cannot be ${role}: it is ${reason}. ${rule}`);
}

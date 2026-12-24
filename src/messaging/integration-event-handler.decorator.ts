import type { IEventContract, IntegrationEvent, StandardOutput } from '@jsisques/ddd-kit/application';
import { SetMetadata } from '@nestjs/common';

export const INTEGRATION_EVENTS_HANDLED = Symbol('INTEGRATION_EVENTS_HANDLED');

export interface IIntegrationEventHandler<TPayload = unknown> {
  handle(event: IntegrationEvent<TPayload>): Promise<void>;
}

/** Marks the only handler of the events of these contracts. Its payload is the output of their schemas. */
export function IntegrationEventHandler<TContracts extends [IEventContract, ...IEventContract[]]>(
  ...contracts: TContracts
): (target: new (...args: never[]) => IIntegrationEventHandler<StandardOutput<TContracts[number]['payload']>>) => void {
  return SetMetadata(INTEGRATION_EVENTS_HANDLED, contracts);
}

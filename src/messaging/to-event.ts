import type { IntegrationEvent } from '@jsisques/ddd-kit/application';

const isText = (value: unknown): boolean => typeof value === 'string' && value !== '';
const isTextOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

/**
 * The event of a job, or `undefined` when its envelope is broken. The payload is checked later, inside
 * the pipeline, so an invalid one becomes a dead letter.
 */
export const toEvent = (data: unknown): IntegrationEvent | undefined => {
  const wire = (data ?? {}) as Record<string, unknown>;
  const occurredAt = typeof wire['occurredAt'] === 'string' ? new Date(wire['occurredAt']) : undefined;
  const isValid =
    isText(wire['eventId']) &&
    isText(wire['name']) &&
    typeof wire['version'] === 'number' &&
    isText(wire['correlationId']) &&
    isTextOrNull(wire['causationId']) &&
    isTextOrNull(wire['tenantId']) &&
    occurredAt !== undefined &&
    !Number.isNaN(occurredAt.getTime());
  return isValid ? ({ ...wire, occurredAt } as unknown as IntegrationEvent) : undefined;
};

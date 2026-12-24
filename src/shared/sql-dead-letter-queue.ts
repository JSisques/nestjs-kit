import {
  assertValidDeadLetterMessage,
  type IDeadLetterEntry,
  type IDeadLetterMessage,
  type IDeadLetterQueue,
  type IntegrationEvent,
} from '@jsisques/ddd-kit/application';
import { generateUuidV7 } from '@jsisques/ddd-kit/domain';

import type { ISqlSession } from './sql-session.js';

interface IRow {
  id: string;
  event: string;
  last_error: string;
  attempts: number;
  recorded_at: string | Date;
}

const toText = (value: unknown): string => {
  try {
    return String(value);
  } catch {
    return 'unprintable value';
  }
};

const toPlain = (value: unknown, seen = new Set<Error>()): unknown => {
  try {
    if (value instanceof Error) {
      // A cycle, or a repetition: its text is enough.
      if (seen.has(value)) return toText(value);
      seen.add(value);
      const { name, message, stack, code, cause } = value as Error & { code?: unknown };
      const optional = (part: unknown) => (part === undefined ? undefined : toPlain(part, seen));
      return {
        name: toPlain(name, seen),
        message: toPlain(message, seen),
        stack: optional(stack),
        code: optional(code),
        cause: optional(cause),
        errors: value instanceof AggregateError ? value.errors.map((error: unknown) => toPlain(error, seen)) : undefined,
      };
    }
    const json = JSON.stringify(value);
    if (json !== undefined) return JSON.parse(json) as unknown;
  } catch {
    // A cycle, a bigint or a getter that throws.
  }
  return toText(value);
};

/**
 * JSON of any thrown value. It must not fail: a message that cannot be dead lettered is delivered
 * again for ever.
 */
const toJson = (value: unknown): string => {
  try {
    return JSON.stringify(toPlain(value));
  } catch {
    // Too deep, such as thousands of causes.
    return JSON.stringify(toText(value));
  }
};

const toEntry = ({ id, event, last_error, attempts, recorded_at }: IRow): IDeadLetterEntry => {
  const stored = JSON.parse(event) as IntegrationEvent;
  return {
    id,
    event: { ...stored, occurredAt: new Date(stored.occurredAt) },
    lastError: JSON.parse(last_error) as unknown,
    attempts,
    recordedAt: new Date(recorded_at),
  };
};

/** `IDeadLetterQueue` in PostgreSQL, for the queue of each ORM. */
export class SqlDeadLetterQueue implements IDeadLetterQueue {
  constructor(private readonly session: ISqlSession) {}

  async record(message: IDeadLetterMessage): Promise<void> {
    assertValidDeadLetterMessage(message);
    await this.session.query<IRow>(
      `insert into ${this.session.table()} (id, event, last_error, attempts, recorded_at) values (?, ?, ?, ?, statement_timestamp())`,
      [generateUuidV7(), JSON.stringify(message.event), toJson(message.lastError), message.attempts],
    );
  }

  async readAll(): Promise<readonly IDeadLetterEntry[]> {
    const rows = await this.session.query<IRow>(
      `select id, event::text as event, last_error::text as last_error, attempts, recorded_at from ${this.session.table()} order by position`,
      [],
    );
    return rows.map(toEntry);
  }

  async remove(id: string): Promise<void> {
    await this.session.query<IRow>(`delete from ${this.session.table()} where id = ?`, [id]);
  }
}

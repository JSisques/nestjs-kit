import {
  assertValidDeadLetterMessage,
  type IDeadLetterEntry,
  type IDeadLetterMessage,
  type IDeadLetterQueue,
  type IntegrationEvent,
} from '@jsisques/ddd-kit/application';
import { generateUuidV7 } from '@jsisques/ddd-kit/domain';
import type { EntityManager } from '@mikro-orm/core';
import type { EntityManager as SqlEntityManager } from '@mikro-orm/postgresql';

import { DeadLetterMessageEntity } from './dead-letter-message.entity.js';
import { tableOf } from './table-of.js';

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

/**
 * `IDeadLetterQueue` over `DeadLetterMessageEntity`. Each operation joins the running transaction, if
 * there is one, and otherwise commits on its own. An error is stored as its name, message, stack,
 * code, cause and errors; entries are kept until they are removed.
 */
export class MikroOrmDeadLetterQueue implements IDeadLetterQueue {
  constructor(private readonly em: EntityManager) {}

  async record(message: IDeadLetterMessage): Promise<void> {
    assertValidDeadLetterMessage(message);
    await this.execute(
      `insert into ${this.table()} (id, event, last_error, attempts, recorded_at) values (?, ?, ?, ?, statement_timestamp())`,
      [generateUuidV7(), JSON.stringify(message.event), toJson(message.lastError), message.attempts],
    );
  }

  async readAll(): Promise<readonly IDeadLetterEntry[]> {
    const rows = await this.execute(
      `select id, event::text as event, last_error::text as last_error, attempts, recorded_at from ${this.table()} order by position`,
      [],
    );
    return rows.map(toEntry);
  }

  async remove(id: string): Promise<void> {
    await this.execute(`delete from ${this.table()} where id = ?`, [id]);
  }

  private table(): string {
    return tableOf(this.em, DeadLetterMessageEntity);
  }

  /** In the running transaction, if there is one. */
  private execute(sql: string, params: unknown[]): Promise<IRow[]> {
    return (this.em as SqlEntityManager).execute<IRow[]>(sql, params);
  }
}

import {
  VersionConflictException,
  type DomainEvent,
  type IEventMetadata,
  type IEventStore,
  type IStoredEvent,
} from '@jsisques/ddd-kit/domain';
import type { EntityManager } from '@mikro-orm/core';
import type { EntityManager as SqlEntityManager } from '@mikro-orm/postgresql';

import type { MikroOrmUnitOfWork } from './mikro-orm-unit-of-work.js';
import { StoredEventEntity } from './stored-event.entity.js';
import { tableOf } from './table-of.js';

/** An event as it was stored: its envelope, and its own fields as JSON gives them back. */
export type StoredEventData = IEventMetadata & Readonly<Record<string, unknown>>;

/** By `EVENT_NAME`, the function that builds each event again from what was stored. */
export type EventFactories = Readonly<Record<string, (stored: StoredEventData) => DomainEvent>>;

interface IRow {
  position: string | number | bigint;
  name: string;
  event: string;
}

/**
 * `IEventStore` over `StoredEventEntity`. An append joins the running unit of work, so it is committed
 * or discarded with its data, and otherwise commits on its own. Events are stored as JSON.
 *
 * Appends run one at a time: each one holds a lock until its transaction ends. Positions are then
 * committed in order, so a reader that resumes after the last one it saw never skips an event.
 */
export class MikroOrmEventStore implements IEventStore {
  private readonly factories: ReadonlyMap<string, (stored: StoredEventData) => DomainEvent>;

  constructor(
    private readonly em: EntityManager,
    private readonly unitOfWork: MikroOrmUnitOfWork,
    events: EventFactories,
  ) {
    this.factories = new Map(Object.entries(events));
  }

  async append(stream: string, events: readonly DomainEvent[], expectedVersion: number): Promise<void> {
    const entries = events.map((event) => ({ name: this.nameOf(event), event }));
    const store = () => this.store(stream, entries, expectedVersion);
    await (this.unitOfWork.isRunning ? store() : this.unitOfWork.run(store));
  }

  async read(stream: string, fromVersion: number): Promise<DomainEvent[]> {
    const rows = await this.execute<IRow>(
      `select position, name, event::text as event from ${this.table()} where stream = ? and version >= ? order by version`,
      [stream, fromVersion],
    );
    return rows.map((row) => this.toEvent(row));
  }

  async readAll(afterPosition: number): Promise<IStoredEvent[]> {
    const rows = await this.execute<IRow>(
      `select position, name, event::text as event from ${this.table()} where position > ? order by position`,
      [afterPosition],
    );
    return rows.map((row) => ({ event: this.toEvent(row), position: Number(row.position) }));
  }

  private async store(
    stream: string,
    entries: readonly { readonly name: string; readonly event: DomainEvent }[],
    expectedVersion: number,
  ): Promise<void> {
    const table = this.table();
    // Before the position is taken, and until the transaction ends. By the id of the table, which is
    // the same however its schema is found. Then a new statement, to see what the previous holder committed.
    if (entries.length > 0) {
      await this.execute(`select pg_advisory_xact_lock(hashtextextended('stored_events:' || ?::regclass::oid, 0))`, [table]);
    }
    const storedVersion = await this.storedVersion(stream);
    if (expectedVersion !== storedVersion) throw new VersionConflictException(stream, storedVersion, expectedVersion);
    for (const [index, { event }] of entries.entries()) {
      const version = expectedVersion + 1 + index;
      if (event.aggregateVersion !== version) {
        throw new RangeError(`Event aggregateVersion in stream ${stream} must be ${version}, got ${event.aggregateVersion}`);
      }
    }
    if (entries.length === 0) return;
    // As JSON lists, because PostgreSQL limits the parameters of a statement. Apart, because taking the
    // name out of an object with an event would reject the character U+0000 in the event.
    // The version is checked again in the same statement: a parallel append of this same transaction
    // shares its lock, and an insert that fails would abort the transaction.
    const inserted = await this.execute(
      `insert into ${table} (stream, version, name, event)
      select ?, ?::int + ordinality, name, event
      from rows from (json_array_elements_text(?::json), json_array_elements(?::json))
        with ordinality as entries (name, event, ordinality)
      where (select coalesce(max(version), 0) from ${table} where stream = ?) = ?
      order by ordinality returning position`,
      [
        stream,
        expectedVersion,
        JSON.stringify(entries.map(({ name }) => name)),
        JSON.stringify(entries.map(({ event }) => event)),
        stream,
        expectedVersion,
      ],
    );
    if (inserted.length === 0) throw new VersionConflictException(stream, await this.storedVersion(stream), expectedVersion);
  }

  /** 0 when nothing is stored. */
  private async storedVersion(stream: string): Promise<number> {
    const [last] = await this.execute<{ version: number }>(
      `select version from ${this.table()} where stream = ? order by version desc limit 1`,
      [stream],
    );
    return last?.version ?? 0;
  }

  /** Rejects an event that could not be read back. */
  private nameOf(event: DomainEvent): string {
    const { EVENT_NAME: name } = event.constructor as { EVENT_NAME?: unknown };
    if (typeof name !== 'string') throw new TypeError(`${event.constructor.name} declares no static EVENT_NAME`);
    this.factoryOf(name);
    return name;
  }

  private factoryOf(name: string): (stored: StoredEventData) => DomainEvent {
    const factory = this.factories.get(name);
    if (!factory) throw new Error(`Event ${name} is not in the events of MikroOrmPersistenceModule`);
    return factory;
  }

  private toEvent({ position, name, event }: IRow): DomainEvent {
    const stored = JSON.parse(event) as StoredEventData;
    try {
      return this.factoryOf(name)({ ...stored, occurredAt: new Date(stored.occurredAt) });
    } catch (cause) {
      throw new Error(`Stored event ${name} at position ${position} cannot be built`, { cause });
    }
  }

  private table(): string {
    return tableOf(this.em, StoredEventEntity);
  }

  /** In the running transaction, if there is one. */
  private execute<TRow>(sql: string, params: unknown[]): Promise<TRow[]> {
    return (this.em as SqlEntityManager).execute<TRow[]>(sql, params);
  }
}

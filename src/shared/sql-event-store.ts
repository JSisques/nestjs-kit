import {
  VersionConflictException,
  type DomainEvent,
  type IEventMetadata,
  type IEventStore,
  type IStoredEvent,
} from '@jsisques/ddd-kit/domain';
import type { IUnitOfWork } from '@jsisques/ddd-kit/application';

import type { ISqlSession } from './sql-session.js';

/** An event as it was stored: its envelope, and its `data` as JSON gives it back. Before ddd-kit 0.10, its fields next to the envelope. */
export type StoredEventData = IEventMetadata & Readonly<Record<string, unknown>>;

/** By `EVENT_NAME`, the function that builds each event again from what was stored. */
export type EventFactories = Readonly<Record<string, (stored: StoredEventData) => DomainEvent>>;

interface IRow {
  position: string | number | bigint;
  name: string;
  event: string;
}

/** `IEventStore` in PostgreSQL, for the event store of each ORM. */
export class SqlEventStore implements IEventStore {
  private readonly factories: ReadonlyMap<string, (stored: StoredEventData) => DomainEvent>;

  constructor(
    private readonly session: ISqlSession,
    private readonly unitOfWork: IUnitOfWork & { readonly isRunning: boolean },
    events: EventFactories,
    /** Where the application declares them, for the error messages. */
    private readonly moduleName: string,
  ) {
    this.factories = new Map(Object.entries(events));
  }

  async append(stream: string, events: readonly DomainEvent[], expectedVersion: number): Promise<void> {
    const entries = events.map((event) => ({ name: this.nameOf(event), event }));
    const store = () => this.store(stream, entries, expectedVersion);
    await (this.unitOfWork.isRunning ? store() : this.unitOfWork.run(store));
  }

  async read(stream: string, fromVersion: number): Promise<DomainEvent[]> {
    const rows = await this.session.query<IRow>(
      `select position, name, event::text as event from ${this.session.table()} where stream = ? and version >= ? order by version`,
      [stream, fromVersion],
    );
    return rows.map((row) => this.toEvent(row));
  }

  async readAll(afterPosition: number): Promise<IStoredEvent[]> {
    const rows = await this.session.query<IRow>(
      `select position, name, event::text as event from ${this.session.table()} where position > ? order by position`,
      [afterPosition],
    );
    return rows.map((row) => ({ event: this.toEvent(row), position: Number(row.position) }));
  }

  private async store(
    stream: string,
    entries: readonly { readonly name: string; readonly event: DomainEvent }[],
    expectedVersion: number,
  ): Promise<void> {
    const table = this.session.table();
    // Before the position is taken, and until the transaction ends. By the id of the table, which is
    // the same however its schema is found. Then a new statement, to see what the previous holder committed.
    if (entries.length > 0) {
      await this.session.query(`select pg_advisory_xact_lock(hashtextextended('stored_events:' || ?::regclass::oid, 0))`, [table]);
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
    const inserted = await this.session.query(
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
    const [last] = await this.session.query<{ version: number }>(
      `select version from ${this.session.table()} where stream = ? order by version desc limit 1`,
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
    if (!factory) throw new Error(`Event ${name} is not in the events of ${this.moduleName}`);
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
}

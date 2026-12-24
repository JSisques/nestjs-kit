import { UnitOfWorkNotActiveException } from '@jsisques/ddd-kit/infrastructure';
import type { DataSource, EntityManager } from 'typeorm';

import { ScopedUnitOfWork } from '../shared/scoped-unit-of-work.js';

/**
 * `IUnitOfWork` over the transactions of TypeORM, which have no context: only what is written through
 * `manager` joins the running one. An injected `Repository` or `EntityManager` commits on its own.
 *
 * A `run` inside another one joins it through a savepoint: an inner failure discards only its own
 * changes, and an outer failure discards everything.
 *
 * Await every write before the work settles: TypeORM sends the ones still pending after the ROLLBACK,
 * where they commit on their own.
 *
 * Await each nested run: a second one while the first runs is rejected, because both would share a
 * connection and mix their savepoints. A nested run that ends after the outer work has settled is
 * discarded and rejects with `UnitOfWorkNotActiveException`; the outer run waits for it before it
 * commits, so a nested run must not wait for the outer one to end.
 */
export class TypeOrmUnitOfWork extends ScopedUnitOfWork<EntityManager> {
  constructor(private readonly dataSource: DataSource) {
    super();
  }

  /**
   * The `EntityManager` of the running transaction, or that of the `DataSource` outside a run. Read it each
   * time: do not keep it. Throws `UnitOfWorkNotActiveException` in code that outlived its run, whose writes
   * would be committed even if the run failed.
   */
  get manager(): EntityManager {
    const running = this.transaction;
    if (!running && this.startedInRun) throw new UnitOfWorkNotActiveException();
    return running ?? this.dataSource.manager;
  }

  protected async transact<T>(outer: EntityManager | undefined, work: (manager: EntityManager) => Promise<T>): Promise<T> {
    // TypeORM answers a savepoint that fails by ending the whole transaction, and what the outer work
    // wrote next would commit on its own.
    if (outer) {
      await this.assertNotAborted(outer);
      return outer.transaction(work);
    }
    return this.dataSource.transaction(async (manager) => {
      const result = await work(manager);
      await this.assertNotAborted(manager);
      return result;
    });
  }

  /**
   * After a failed statement, even if the work caught its error, PostgreSQL rejects every other one, but
   * answers COMMIT with a rollback that TypeORM takes for a commit.
   */
  private async assertNotAborted(manager: EntityManager): Promise<void> {
    await manager.query('select 1');
  }
}

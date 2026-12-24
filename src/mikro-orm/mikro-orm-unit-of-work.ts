import type { EntityManager, MikroORM } from '@mikro-orm/core';

import { ScopedUnitOfWork } from '../shared/scoped-unit-of-work.js';

/**
 * `IUnitOfWork` over `em.transactional`: an injected `EntityManager` joins the transaction, and each
 * run has its own identity map.
 *
 * A `run` inside another one joins it through a savepoint: an inner failure discards only its own
 * changes, and an outer failure discards everything. Objects loaded outside the inner run are other
 * instances than the ones it loads, so change in it only what it loads itself.
 *
 * Await each nested run: a second one while the first runs is rejected, because both would share a
 * connection and mix their savepoints. A nested run that ends after the outer work has settled is
 * discarded and rejects with `UnitOfWorkNotActiveException`; the outer run waits for it before it
 * commits, so a nested run must not wait for the outer one to end.
 *
 * A `run` inside an `em.transactional` of the application is nested in it, with the same rule: await
 * each one before the next.
 */
export class MikroOrmUnitOfWork extends ScopedUnitOfWork<EntityManager> {
  /** The transactions of the application with a run in progress. */
  private readonly joined = new WeakSet<object>();

  constructor(private readonly orm: MikroORM) {
    super();
  }

  protected async transact<T>(outer: EntityManager | undefined, work: (em: EntityManager) => Promise<T>): Promise<T> {
    // Code that outlived its run still carries the finished transaction of MikroORM, so it starts from a clean fork.
    const stale = !outer && this.startedInRun;
    const em = outer ?? (stale ? this.orm.em.fork({ disableContextResolution: true }) : this.orm.em);
    const joined = this.startedInRun ? undefined : em.getContext(false).getTransactionContext<object>();
    if (joined && this.joined.has(joined)) throw this.overlap();
    if (joined) this.joined.add(joined);
    try {
      // What the outer work has not flushed belongs to it, not to the savepoint of this run.
      await outer?.flush();
      // `clear` keeps a failed run from leaving its changes in objects that someone else flushes later.
      return await em.transactional(work, { clear: true });
    } finally {
      if (joined) this.joined.delete(joined);
    }
  }
}

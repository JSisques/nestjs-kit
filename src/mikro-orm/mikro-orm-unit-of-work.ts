import { AsyncLocalStorage } from 'node:async_hooks';

import type { IUnitOfWork } from '@jsisques/ddd-kit/application';
import { UnitOfWorkNotActiveException } from '@jsisques/ddd-kit/infrastructure';
import type { EntityManager, MikroORM } from '@mikro-orm/core';

/** One `run`. */
interface IScope {
  readonly outer: IScope | undefined;
  readonly actions: (() => Promise<void>)[];
  /** The `EntityManager` of its transaction. */
  em?: EntityManager;
  /** False once its work has settled. */
  open: boolean;
  /** The nested run it has in progress. */
  nested?: Promise<unknown> | undefined;
}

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
export class MikroOrmUnitOfWork implements IUnitOfWork {
  private readonly scopes = new AsyncLocalStorage<IScope>();
  /** The transactions of the application with a run in progress. */
  private readonly joined = new WeakSet<object>();

  constructor(private readonly orm: MikroORM) {}

  /** Whether the caller is inside a running work, where `afterCommit` can be called. */
  get isRunning(): boolean {
    return this.scopes.getStore()?.open === true;
  }

  /**
   * Runs `action` once the outermost transaction has committed, outside its scope, one by one, in
   * the order registered; the actions of a failed run are dropped. A failing action undoes nothing
   * and does not stop the next ones: `run` then rejects with its error, or with an `AggregateError`
   * when several failed. Throws `UnitOfWorkNotActiveException` outside a running work.
   */
  afterCommit(action: () => Promise<void>): void {
    const scope = this.scopes.getStore();
    if (scope?.open !== true) throw new UnitOfWorkNotActiveException();
    scope.actions.push(action);
  }

  async run<T>(work: () => T | Promise<T>): Promise<T> {
    const current = this.scopes.getStore();
    let outer = current;
    while (outer?.open === false) outer = outer.outer;
    // Not that of a run which has ended: MikroORM keeps it in the context.
    const joined = current ? undefined : this.orm.em.getContext(false).getTransactionContext<object>();
    if (outer?.nested || (joined && this.joined.has(joined))) throw new Error('A nested run of this unit of work is still running: await it before starting another one');

    const scope: IScope = { outer, actions: [], open: true };
    // Code that outlived its run still carries the finished transaction of MikroORM, so it starts from a clean fork.
    const stale = !outer && current;
    const running = this.transaction(stale ? this.orm.em.fork({ disableContextResolution: true }) : this.orm.em, scope, work);
    if (outer) outer.nested = running;
    if (joined) this.joined.add(joined);
    let result: T;
    try {
      result = await running;
    } finally {
      if (outer) outer.nested = undefined;
      if (joined) this.joined.delete(joined);
    }

    if (outer) outer.actions.push(...scope.actions);
    else await this.runActions(scope.actions);
    return result;
  }

  private async transaction<T>(em: EntityManager, scope: IScope, work: () => T | Promise<T>): Promise<T> {
    const { outer } = scope;
    // What the outer work has not flushed belongs to it, not to the savepoint of this run.
    await outer?.em?.flush();

    // `clear` keeps a failed run from leaving its changes in objects that someone else flushes later.
    return (outer?.em ?? em).transactional(
      async (transaction) => {
        scope.em = transaction;
        try {
          const result = await this.scopes.run(scope, work);
          if (outer?.open === false) throw new UnitOfWorkNotActiveException();
          return result;
        } finally {
          scope.open = false;
          // Committing while a savepoint is open would commit the changes of the nested run.
          await scope.nested?.catch(() => {});
        }
      },
      { clear: true },
    );
  }

  private async runActions(actions: readonly (() => Promise<void>)[]): Promise<void> {
    const errors: unknown[] = [];
    for (const action of actions) {
      try {
        await action();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, 'Several after-commit actions failed');
  }
}

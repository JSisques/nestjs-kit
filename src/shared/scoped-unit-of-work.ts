import { AsyncLocalStorage } from 'node:async_hooks';

import type { IUnitOfWork } from '@jsisques/ddd-kit/application';
import { UnitOfWorkNotActiveException } from '@jsisques/ddd-kit/infrastructure';

/** One `run`. */
interface IScope<TTransaction> {
  readonly outer: IScope<TTransaction> | undefined;
  readonly actions: (() => Promise<void>)[];
  transaction?: TTransaction;
  /** False once its work has settled. */
  open: boolean;
  /** The nested run it has in progress. */
  nested?: Promise<unknown> | undefined;
}

/** What the units of work of the ORMs share: which run the caller is in, the nested ones and `afterCommit`. */
export abstract class ScopedUnitOfWork<TTransaction> implements IUnitOfWork {
  private readonly scopes = new AsyncLocalStorage<IScope<TTransaction>>();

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
    const outer = this.openScope();
    if (outer?.nested) throw this.overlap();

    const scope: IScope<TTransaction> = { outer, actions: [], open: true };
    const running = this.transact(outer?.transaction, async (transaction) => {
      scope.transaction = transaction;
      try {
        const result = await this.scopes.run(scope, work);
        if (outer?.open === false) throw new UnitOfWorkNotActiveException();
        return result;
      } finally {
        scope.open = false;
        // Committing while a savepoint is open would commit the changes of the nested run.
        await scope.nested?.catch(() => {});
      }
    });
    if (outer) outer.nested = running;
    let result: T;
    try {
      result = await running;
    } finally {
      if (outer) outer.nested = undefined;
    }

    if (outer) outer.actions.push(...scope.actions);
    else await this.runActions(scope.actions);
    return result;
  }

  /** Runs `work` in a transaction of its own, or in a savepoint of `outer`. */
  protected abstract transact<T>(outer: TTransaction | undefined, work: (transaction: TTransaction) => Promise<T>): Promise<T>;

  /** The transaction of the innermost run still open around the caller. */
  protected get transaction(): TTransaction | undefined {
    return this.openScope()?.transaction;
  }

  /** Whether the caller was started inside a run, even if it has ended. */
  protected get startedInRun(): boolean {
    return this.scopes.getStore() !== undefined;
  }

  protected overlap(): Error {
    return new Error('A nested run of this unit of work is still running: await it before starting another one');
  }

  private openScope(): IScope<TTransaction> | undefined {
    let scope = this.scopes.getStore();
    while (scope?.open === false) scope = scope.outer;
    return scope;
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

import type { EntityManager } from '@mikro-orm/core';

/**
 * An `EntityManager` with an empty identity map in the running transaction, if there is one. What the
 * application changed there through its own is flushed first, so a repository always sees it.
 */
export const openEntityManager = async (em: EntityManager): Promise<EntityManager> => {
  if (em.isInTransaction()) await em.flush();
  return em.fork({ keepTransactionContext: true });
};

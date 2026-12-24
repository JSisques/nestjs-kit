# TypeORM module

`/typeorm` implements the persistence ports of ddd-kit with TypeORM 1 on PostgreSQL. Issue #5.
Four chained pull requests, one per task. Checks: test-first with `pnpm vitest run src/typeorm`, then `pnpm check`.

## Specs

Quoted from issue #5 and the owner's answers:

- S1: "read and write repositories, `Criteria` to query builder, `IPersistenceMapper`, `IUnitOfWork`, `IOutbox`, `IInbox`."
- S2: "Solo PostgreSQL"
- S3: "Paridad con /mikro-orm": "Añade event store y dead letter queue en esta misma issue."
- S4: migrations as in `/mikro-orm`: "El kit exporta las entidades y la aplicación las añade a su DataSource y genera sus migraciones"
- S5: the rule accepted for both modules: "todo cambio en esas tablas se publica como incompatible, con el SQL necesario en las notas de la versión."
- S6: four chained PRs: "Unidad de trabajo", "Repositorios y `Criteria`", "Outbox, inbox y dead letter queue", "Event store"

## Design

Decided by the parent. The behavior is that of `/mikro-orm` unless this says otherwise.

- The application configures TypeORM with `@nestjs/typeorm`. The kit only injects `DataSource`, and does not import `@nestjs/typeorm` outside the tests. `typeorm` is an optional peer.
- TypeORM has no transaction in the context: an injected `Repository` or `EntityManager` does not join a run. `TypeOrmUnitOfWork.manager` gives the manager of the running transaction, or that of the `DataSource`. The kit does not patch the `DataSource`.
- TypeORM has no identity map, so there is no `ENTITY_MANAGER_MIDDLEWARE` and nothing to flush.
- TypeORM does not see that PostgreSQL answers the COMMIT of an aborted transaction with a rollback. The unit of work runs `select 1` before it commits, which fails there. It also does so before a nested run: TypeORM answers a failed SAVEPOINT by rolling back the whole transaction, and what the outer work writes next would commit on its own.
- The scopes, `afterCommit` and the rule of one nested run at a time are shared by both units of work, in `src/shared`.
- The write repository stores the children level by level and does not use the cascades of TypeORM.
- `/messaging` takes the tokens `OUTBOX`, `INBOX` and `DEAD_LETTER_QUEUE` from `/mikro-orm`. T3 moves them to `src/shared`, so both modules provide the same ones.

## Tasks

- [x] T1 (S1, S2) Module, unit of work, middleware, ADR-0021. Inline. Merged as 8436940 (#55).
- [x] T2 (S1) Repositories and `Criteria`. Worker. Merged as 88a3d38 (#56).
- [x] T3 (S1, S3, S4, S5) Outbox, inbox and dead letter queue, shared tokens, the rule of S5 in the docs of both modules. Worker. Merged as 4bc9f7e (#57).
- [x] T4 (S3, S4) Event store. Worker. Branch `feat/typeorm-event-store`.

Docs in each task: README, ROADMAP, ADR index, feature page, errors.

## Log

- L1 (user, verbatim): "Tenemos que hacer esta issue http://github.com/JSisques/nestjs-kit/issues/5"
- L2 (user): from a questionnaire, "Solo PostgreSQL", "Paridad con /mikro-orm", "Tres PRs encadenadas". On the migrations: "Explicame que recomiendas con tradeoffs y ventajas".
- L3 (user, verbatim): "Lo voy a usar en más apps, como lo hemos gestionado en mikro-orm tema migraciones?"
- L4 (user, verbatim): "Si perfecto", to migrations in each application, the rule of S5 and four PRs instead of three.
- L5 (T1 evidence): `pnpm check`, 805 tests pass in 48 s; `src/typeorm` also passes on TypeORM 1.0.0. Without the `select 1`, a command whose insert failed resolved with nothing stored, and a write after a nested run that could not start was committed on its own. Extracting the scopes broke a run started by an action inside `em.transactional` of MikroORM, which no test covered: fixed, with a test.
- L6 (T1 review and verification): both found that code which outlived a failed run wrote through the `DataSource`: `manager` now throws there. The verifier compared `/mikro-orm` with its previous version in 28 scenarios and found no difference. It also reproduced that TypeORM stores a write still pending when the transaction rolls back: it does so without the kit too, so it is documented, not fixed.
- L7 (user, verbatim): "Fusionala y limpia si el ci está verde", to PR #55.
- L8 (T2 evidence): RED with a naive implementation, 75 of 82 tests failed; all pass now. The filters and orders are compared with `InMemoryReadRepository` over the same rows. The worker found that TypeORM moves a child whose id is stored under another aggregate, silently; the parent made `save` reject it.
- L9 (T2 review and verification): that check rejected a move inside one aggregate, compared only one column of a composite key and left a race. TypeORM alone deletes a grandchild that changes parent, and cannot replace a one-to-one child. The repository now stores the tree itself (`aggregate-tree.ts`), without cascades. The verifier compared 6000 generated criteria with `applyCriteria`, with no difference, and found no SQL injection.
- L10 (user): the correction of T2 is larger than the open native review admits. Asked, the owner chose "Descartarla y revisar de nuevo".
- L11 (user): the verifier asked to rerun a probe that a safety guard had blocked for its text (`...key(`), with that helper renamed. The owner allowed it.
- L12 (T2, second verification): 560 random sequences of saves over trees of three levels, no difference between the model and what is stored. It found that removing a child cascaded to its parent when their relation says so, one query for each new child instead of one for each entity, and that subclasses were stored as their base. All fixed; the number of queries has no test, nor has a child relation declared `eager` and not named in `relations`, which every save rejected.
- L13 (user, verbatim): "Nada saltate la revision entonces", to the native review of T2, whose reviewer timed out twice without a result.
- L14 (user, verbatim): "Fusiona cuando el ci este en verde y limpia", to PR #56.
- L15 (T3 evidence): `pnpm check`, 923 tests pass, and `src/typeorm` on TypeORM 1.0.0. The SQL of the outbox, the inbox and the dead letter queue moved to `src/shared`, over `ISqlSession`; the specs of `/mikro-orm` and `/messaging` pass unedited. `tables.spec.ts` proves that both ORMs create the same tables.
- L16 (T3 review and verification): the native review approved it. The verifier found no fault in the code: the same SQL for `/mikro-orm` in 84 comparisons, 900 deliveries of 60 messages with random failures stored once each, 600 entries sent once by six relays. The commands of the migrations in the README ended well without creating the tables: fixed.
- L17 (user, verbatim): "Si", to merging PR #57 once its CI is green.
- L18 (T4 evidence): `pnpm check`, 940 tests pass, and `src/typeorm` on TypeORM 1.0.0. The SQL of the event store moved to `src/shared` unchanged, and the spec of `/mikro-orm` passes unedited. An append through one ORM waits for one through the other on the same table.
- L19 (T4): `messaging.spec.ts` failed once. It replayed a dead letter before the inbox had released its claim, which is rejected: reproduced with a slow release, and both specs now wait for it.
- L20 (T4 review and verification): the native review approved it. The verifier found nothing missing in S1-S6: random concurrent appends through both ORMs left no gap and no lost event, and the packed kit runs in an application that has only TypeORM.

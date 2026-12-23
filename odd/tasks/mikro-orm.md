# MikroORM module

`/mikro-orm` implements the persistence ports of ddd-kit with MikroORM 7 on PostgreSQL. Issue #19, release 0.2.0.
Three pull requests, one per task. Checks: test-first with `pnpm vitest run src/mikro-orm`, then `pnpm check`.

## Specs

Quoted from issue #19 and the owner's answers:

- S1: "PostgreSQL, tested in CI against a real server"
- S2: "`0.2.0` ships everything: repositories, unit of work, outbox and inbox."
- S3: "una transacción por comando y un `EntityManager` separado para cada petición y mensaje"
- S4: "leer, guardar, filtrar con `Criteria` y detectar cuándo dos procesos modifican lo mismo a la vez"
- S5: "los eventos se guardan en la misma transacción que los datos, y un mensaje repetido no se procesa dos veces"
- S6: "An application installs only the ORM it uses: each module has its own subpath and optional peers (ADR-0003)."

## Design

Decided by the parent; public names are fixed. The in-memory adapters of ddd-kit are the reference for behavior.

### Common

- The application configures MikroORM with `@mikro-orm/nestjs`. The kit only injects `MikroORM` from `@mikro-orm/core`, never calls `forRoot` for the application, never enables `allowGlobalContext`, and does not import `@mikro-orm/nestjs` outside the tests.
- `@mikro-orm/core` and `@mikro-orm/postgresql` are optional peers. MikroORM needs Node `>=22.17`; the minimum of the kit does not change, because the peer is optional (ADR-0004). On an older Node the tests of `src/mikro-orm` are left out by `vitest.config.ts`, with a message.
- Tests run against PostgreSQL 18 in a container that `@testcontainers/postgresql` starts, so `pnpm check` is the same command locally, in CI and in `publish.yml`. Without Docker they fail; they are never skipped in silence.
- Entities in the tests use `defineEntity` or `EntitySchema`, not decorators.

### T1: unit of work

- `MikroOrmPersistenceModule.forRoot()`, global. Not `MikroOrmModule`, which `@mikro-orm/nestjs` has.
- `UNIT_OF_WORK` (an `IUnitOfWork`) is a `MikroOrmUnitOfWork`. `run` opens a transaction with `em.transactional`, so an `EntityManager` that the application injects joins it.
- `UNIT_OF_WORK_MIDDLEWARE`: the `UnitOfWorkCommandBusMiddleware` of ddd-kit over it, for `commandMiddlewares` of `CqrsModule`.
- `ENTITY_MANAGER_MIDDLEWARE`: runs a message inside `RequestContext.create`, for queries and events handled outside an HTTP request. Inside a unit of work the transaction still wins.
- A `run` inside another joins it through a savepoint: an inner failure discards only its own changes, and an outer failure discards everything.
- Two nested runs of one unit at the same time share a connection, and their savepoints would mix. The second one is rejected with an error that says to await the first. This differs from the in-memory adapter and is documented.
- `afterCommit(action)` of `MikroOrmUnitOfWork` runs an action once the outermost transaction has committed, outside its scope, one by one, in order; the actions of a failed run are dropped. Failures behave as in `InMemoryUnitOfWork`. Outside a run, or after it settled, it throws `UnitOfWorkNotActiveException`. T2 publishes the domain events with it.

### T2: repositories

- `MikroOrmWriteRepository({ em, unitOfWork, eventBus, entity, mapper, populate? })` is an `IWriteRepository` and `IDeleteRepository`; `MikroOrmReadRepository({ em, entity, toView, populate? })` is an `IReadRepository`. The application extends them, one class per aggregate or view.
- The mapper is the `IPersistenceMapper` of ddd-kit. Its model is a plain object (`toPOJO`): collections are arrays and references are ids, so the mapper knows nothing of MikroORM. `populate` names the relations that are part of the aggregate.
- The entity has an integer `version` property. The version check is in the `WHERE` of an update that also takes the row lock, so conflicts surface at `save`, as `VersionConflictException`. The children are written after it.
- Every operation works in a clean fork of the current transaction, after flushing what the application changed through its own `EntityManager`: it sees the database, never a stale identity map.
- Outside a run, `save` and `delete` open one. Events are stamped, published after the commit and cleared as in `InMemoryWriteRepository`.
- `Criteria` gives the results of `applyCriteria`: `neq` includes nulls, `contains` is an escaped, case-sensitive `$like`, nulls sort last. The primary key breaks ties, so pages do not overlap. The order of strings is the collation of the database.

### T3: outbox and inbox

- `MikroOrmPersistenceModule` provides `OUTBOX` (`MikroOrmOutbox`, an `IOutbox`) and `INBOX` (`MikroOrmInbox`, an `IInbox`). `forRoot({ inboxLeaseMs? })`: the contract of `IInbox` asks that the claims of a crashed process expire; 5 minutes by default.
- The kit exports the entities `OutboxMessageEntity` (`outbox_messages`) and `InboxMessageEntity` (`inbox_messages`). The application adds them to `entities`, so its own migrations create the tables. An application that uses neither registers neither.
- Every operation joins the running transaction, if there is one, and otherwise commits on its own. None asks for a second connection while the caller holds one: with a full pool that hangs (L10).
- `append` outside a run throws `UnitOfWorkNotActiveException`. Entries are claimed in the order in which they were appended (a sequence), not in that of the commits, which keeps the order within one aggregate without serializing every command.
- `claimPending` is a single statement with `FOR UPDATE SKIP LOCKED`, so parallel relays never share an entry. Leases use the clock of the database, which every instance shares.
- `claim` of the inbox is a single upsert. Outside a run, a parallel claim answers `in-progress`. When the application claims, handles and completes inside one run, a duplicate waits for the first to end, and a crash or a failure discards the claim with the data: each message is handled exactly once. This replaces the first idea, a claim outside the transaction, which needs a second connection and leaves the claim held after a rollback.
- Events and inbox values are stored as JSON: a payload must be made of what JSON can hold.
- The SQL honors the schema that the application configures in MikroORM.

## Tasks

- [x] T1 (S1, S3, S6) Module, unit of work, middlewares, PostgreSQL tests, CI. ADR-0011: MikroORM first, how it is isolated and tested. Worker. Commit `feat(mikro-orm): ...`
- [x] T2 (S4) Repositories. Inline. Branch `feat/mikro-orm-repositories`.
- [x] T3 (S5) Outbox and inbox. Worker (context backstop). Branch `feat/mikro-orm-outbox-inbox`, on top of T2. ADR-0012 and the architecture docs of `/mikro-orm`.

Docs in each task: README (module table and usage section), ROADMAP, ADR index, local-setup (Docker).

## Log

- L1 (user, verbatim): "acuerdate de añadir una issue para meter mikro-orm tambien"
- L2 (user, verbatim): "Usará mikro-orm", to which ORM the next project uses.
- L3 (user): from a questionnaire, PostgreSQL and "Todo a la vez" for 0.2.0.
- L4 (T1 evidence): `pnpm check` on Node 26.12.1, 8 files and 184 tests pass in 11 s; on Node 20.19.0, 162 pass and `src/mikro-orm` is left out with its message; `vitest run` on 24.0.0, 184 pass. S1 and S3 are proved by `src/mikro-orm/mikro-orm.module.spec.ts`, S6 by `src/cqrs/imports.spec.ts`. The first RED was only the missing module; removing the flush, the `clear`, the wait or the clean fork from the unit of work each makes a test fail.
- L5 (T1, peers): 7.0.0 passes the check, but `@mikro-orm/postgresql` 7.0.0 declares `@mikro-orm/core` 6 as its peer, so the range is `^7.0.1`. 7.0.1 passes the `check-lowest-peers` steps, and 7.2.16 the check.
- L6 (T1, design): each run clears the identity map of its transaction (`em.transactional` copies it by default, which leaks the changes of a failed run), and a nested run flushes the outer one first. The outer run waits for a nested one still running before it commits, unlike the in-memory adapter: a nested run that waits for the outer one to end would hang.
- L7: the review inferred that a run could succeed with nothing stored: PostgreSQL aborts the transaction when a statement fails, and answers its COMMIT with a silent rollback. Run against each version: true up to MikroORM 7.2.5, false from 7.2.6, whose driver rejects that COMMIT. The peers are now `^7.2.6` instead of L5, and tests with a caught insert, a caught flush and the flush before a nested run keep it.
- L8 (user, verbatim): "Tenemos que hacer esta issue https://github.com/JSisques/nestjs-kit/issues/19". T1 was merged in #24; T2 starts.
- L9 (T2 evidence): `pnpm check` on Node 22.24.0, 236 tests pass; `src/mikro-orm` also passes on MikroORM 7.2.6. S4 is proved by `src/mikro-orm/repositories.spec.ts`, where the filters and orders are compared with `InMemoryReadRepository` over the same rows. ddd-kit does not export `stampEventEnvelopes`, so the write repository repeats it.
- L10 (T2 review and verification): both found that a repeated create read the stored version through a second connection, which hangs when the pool is full; new ids now take an advisory lock instead. Embeddables were merged with the stored value; they are now replaced. Numbers inside JSON sort as text: documented, not built. The independent verifier ran 310 combinations against `applyCriteria`.
- L11 (user): agreed to run `gentle-ai sync --agent pi`, which the native review needed.
- L12 (T3 evidence): `pnpm check` passes with 278 tests, and `src/mikro-orm` on MikroORM 7.2.6. S5 is proved by `src/mikro-orm/outbox-inbox.spec.ts`. The parent added the unique index on `position`.
- L13 (T3 review and verification): the review approved it. The verifier found that the SQL of the outbox and inbox always went to `public`, whatever the `search_path`; fixed with a test. Also added after them: `processed_at` in the inbox, so that old rows can be deleted; all column names pinned; the order of the outbox documented as holding with one relay at a time.
- L14 (user, verbatim): "y si crealas y haz esto tambien Quedan dos mejoras menores de tests: probar una estrategia de nombres de columnas personalizada y liberar siempre la transacción en el test de reclamaciones paralelas." The first test found that `.name()` of MikroORM does not pin the column, although its docs call it an alias of `fieldName`: the entities now use `fieldName`.

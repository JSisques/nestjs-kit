# Jobs module

`/jobs` runs, schedules and publishes background jobs over BullMQ, with the ports of ddd-kit 0.9. Issue #102.
One pull request. Checks: test-first with `pnpm vitest run src/jobs`, then `pnpm check`. Branch `feat/jobs`.

## Specs

Quoted from issue #102. "Where the names of the examples differ, the ones of ddd-kit win."

- S1: "A job gets the same UUID each time it is delivered, and in each retry"
- S2: "A failed job is retried with the default, or with its own option, and stays in the failed ones when it has no attempts left"
- S3: "Data that does not match the schema fails the job in its first attempt"
- S4: "With two apps, each scheduled run is enqueued once"
- S5: "A run longer than its interval does not overlap with the next one, also with two apps"
- S6: "`publish` fails at once with Redis down, and within its limit with a Redis that accepts the connection and does not answer. Both answer 503 over HTTP"
- S7: "An app that started with Redis down publishes when it is back, with no restart"
- S8: "`app.close()` ends with a running job when Redis is up, down, and connected without answering. The job finishes in the three cases"
- S9: "With `maxSilenceMs`, readiness answers 503 when a schedule has not finished well for longer than that, both when its runs fail and when one never ends, and 200 again after a good run"
- S10: "A new schedule is healthy until `maxSilenceMs` passes, and a restart does not start that time again"
- S11: "With two replicas, both give the same answer, whichever ran the job"
- S12: "A schedule without `maxSilenceMs` does not change the health"
- S13: "The logs of a run have its id as `correlationId`, and a stalled job is logged"
- S14: "No error or log shows the URL of Redis"
- S15: "An app that does not use the module does not need `bullmq` or `ioredis`"
- S16: "The README has an example of each part, and when to use a job or an integration event"
- S17: "Two jobs for the same queue stop the start." "A pattern that is not valid stops the start."
- S18: "With `forRootAsync`, like the other modules."
- S19: "An optional indicator for `/health`: unhealthy at once without a connection."
- S20: "The app can listen before the jobs start, so that the health checks answer while Redis is down."
- S21 (L7-L9): one module, `/jobs`, that chooses its technology with `backend`. The kit has them ready, and loads only the libraries of the chosen one. Here `redis`; PostgreSQL and a backend of the application, in #108

## Design

- `JobsModule.forRoot({ backend, prefix, retry?, keep?, shutdownTimeoutMs? })` and `forRootAsync`. Global.
- `@QueueJob({ queue, schema?, concurrency?, schedule? })` marks an `IJobHandler`. ddd-kit has no decorator, so it keeps the name of the issue.
- `JOB_PUBLISHER` is an `IJobPublisher`. The contract may carry the `prefix` of another application, and a third argument changes the retries.
- Two connections. One never waits: no offline queue and a limit of 2 seconds, for publishing and for the health. The other waits for Redis, for the workers, and only opens when there are jobs.
- The jobs start in the background once Redis is ready, and a failed start is tried again. What does not need Redis (patterns, names, options) is checked before, and stops the start.
- `JobsHealthIndicator` is optional because the application lists it in its providers. `schedules` appears on its own when a schedule has `maxSilenceMs`.
- The date of the last good run goes to the hash `<prefix>:schedules` through the connection of the worker, just before BullMQ completes the job, so Redis never has the completion without the date.

## Tasks

- [x] T1 (all but S16) Module and tests. Inline. Commit 3d14ed2. Risk: item 4 (shutdown while jobs run).
- [x] T2 (S16) README, ADR-0025, feature document, errors, threat model, roadmap. Inline. The commit after T1.
- [x] T3 (S21) `backend` and the seam `IJobsBackend`, internal. Inline. Risk: item 4 (the shutdown moves to the backend).

## Log

- L1 (user, verbatim): "Tenmos que hacer la issue 102"
- L2 (user, verbatim): "La 0.9.0 d ddd-kit se está publicando". The module needs its ports and `generateUuidV5`.
- L3 (evidence): the tests were written after the module. The first run had 45 of 47 green; the 2 failures were of the tests. Then `src/jobs` passed 3 times in a row, and `pnpm check` with 1657 tests.
- L4 (decision): `/messaging` keeps its shutdown without a limit for a silent Redis. The issue says that both "could share the fix", which is not a criterion.
- L5 (native review, approved): 9 advisory findings. Fixed, each with a test that failed before: the connection stayed open when a test replaced `JOB_PUBLISHER`; Node.js warned of a leak with many jobs; an old date made a schedule that is watched again unhealthy at once, so every schedule now stores its dates. Documented: Redis losing its data, `schedules` failing without Redis, and publishing before the first connection. Left: a start that fails is logged every second.
- L6: the independent verifier ended without a report. `pnpm check` passes with 1660 tests.
- L7 (user, verbatim): "Me estoy dando cuenta que estamos cerrando siempre que sea redis y en el kit la tecnología deberia ser agnostica, deberíamos poder dar mas opciones o hacerlo extensible que opinas". To the proposal of S21, an issue for `/messaging` and another for a second technology: "si y crea la issue 2 y la 3 para postgresql".
- L8 (user, verbatim): "Creo que no lo estamos haciendo configurable, la idea es tener un solo jobs/bullmq pero que el canal digamos pueda ser configurable o seleccionable y en el kit motnamos todo ya (pudiendo overwrite en el cliente) por ejemplo seleccionamos en una app el modulo de jobs y que se pueda configurar para redis postgres etc etc es decir el kit ya vendría preconfigurando pudiendo seleccionar la tecnologia o dando la posibilidad de que el cliente lo configure para el suyo entiendes?"
- L9 (user, verbatim): "Incluso no haría falta lo de jobs/bnullmq se puede meter todo en /jobs no?". It replaces the two subpaths of L7, which were pushed and never merged.
- L10 (native review of the backend, approved): fixed that a watched job of a factory was refused or not depending on the time of the import. Documented and tested that a handler which throws `InvalidJobDataException` is not retried.

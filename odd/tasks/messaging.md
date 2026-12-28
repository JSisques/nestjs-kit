# Messaging module

`/messaging` runs the relay of the outbox and the consumer of ddd-kit with the application, over BullMQ. Issue #9.
One pull request. Checks: test-first with `pnpm vitest run src/messaging src/mikro-orm`, then `pnpm check`. Worktree `nestjs-kit-messaging`, branch `feat/messaging`.

## Specs

Quoted from issue #9 and the owner's answers:

- S1: "Runs `OutboxRelay` and `MessageConsumerPipeline` with the life cycle of the application".
- S2: "connects `IMessagePublisher` and `IMessageConsumer` to a broker."
- S3: "To decide first: the broker (the old kit used Kafka)." → "BullMQ sobre Redis": "cada evento va a un consumidor, y para varios hay que publicar en una cola por suscriptor. No garantiza el orden con varios workers."
- S4: "It needs a durable outbox, so it goes after the TypeORM module." → `/mikro-orm` already has one, so it does not wait for #5.
- S5: who provides the durable dead letter queue → "Tabla en /mikro-orm": "El kit añade una implementación en PostgreSQL con su entidad, como el outbox y el inbox. La aplicación crea la migración."
- S6 (#44): "Move the peer range to `^0.5.0`, ideally before publishing 0.2.0." "The kit installs next to ddd-kit 0.5.0 without a peer warning". "The tests run against ddd-kit 0.5.0".
- S7 (#107): "An application chooses the technology with `backend`, and its handlers do not change". "Importing `/messaging` loads neither `bullmq` nor `ioredis` until `redis` is chosen, and a test proves it". "The tests of `/messaging` pass with no change but the option". "The README, the ADR-0020 and the feature document explain the option"
- S8 (#107): "An application that uses `connection` still works, or the release is marked as breaking and says what to change" → the owner chose to remove it now, and not to mark the release as breaking (L13). The README says what to change.

## Design

- `MessagingModule.forRoot({ backend, relay?: { queues, intervalMs? }, consumer?: { queue, concurrency?, retry? } })`. A process may run one, both or none.
- Every event goes to every queue of `relay.queues`, one per subscriber. A consumer skips the events that it has no handler for.
- `@IntegrationEventHandler(contract, ...)` marks a handler and registers its contracts; the payload it gets is the output of the schema.
- The job is the envelope of the event as JSON. Its payload is checked inside the pipeline, so an invalid one becomes a dead letter that can be replayed. Only a broken envelope goes to the failed jobs of BullMQ.
- No `jobId`: the inbox already drops duplicates, and BullMQ would ignore a job whose id it still keeps.
- When `deliver` rejects, BullMQ delivers the job again without a limit of attempts.
- `MESSAGE_CONSUMER` is exported, to replay a dead letter with `deliver`.
- `bullmq` 6 and `ioredis` are optional peers that only `/messaging` loads. In BullMQ 6 `ioredis` is itself a peer.
- `OUTBOX`, `INBOX` and `DEAD_LETTER_QUEUE` are injected as required, from a global module, and also exported by `/messaging`. `/messaging` imports the tokens of `src/mikro-orm/tokens.ts` and never MikroORM.
- Relay loop: `relay()`, wait `intervalMs` (1000), repeat, never two at once. A failure is logged as `warn` and the next pass tries again. Started in `onApplicationBootstrap`.
- Shutdown in `onModuleDestroy`, before the database closes: the relay takes no new entry and waits for the one in progress, the worker waits for its running jobs, then the connections close. A Redis that is down must not hang the shutdown or the relay for ever, nor crash the process with an unhandled `error` event.

## Tasks

- [x] T1 (S5) `MikroOrmDeadLetterQueue`, its entity, token, tests and docs. Inline.
- [x] T2 (S1-S4, S5 tokens) `/messaging`, tests, README, ADR-0020, architecture docs. Inline. Risk: item 4 (shutdown while messages run).
- [x] T3 (S6) ddd-kit 0.5. `main` already had the range and `prune` (#46, #47), so this branch only proves S6 with the new modules.
- [x] T4 (S7, S8) `backend` and the seam `IMessagingBackend`, internal. Branch `feat/messaging-backend`. Inline. Risk: item 4 (the shutdown moves to the backend).

## Log

- L1 (user, verbatim): "En un worktree propio tenemos que hacer esta https://github.com/JSisques/nestjs-kit/issues/9"
- L2 (user): from a questionnaire, broker "BullMQ sobre Redis (recomendada)"; dead letters "Tabla en /mikro-orm (recomendada)". `house-radar` already runs BullMQ, and `homelab` removed Kafka.
- L3 (user, verbatim): "Puedes subir la version de ddd-kit a la 0.5 y cuando cres la pr tambien cierra la 44". It reopens nothing in T1 or T2. `prune` is what #29 asks for.
- L4 (T1, T2 evidence): by a delegated writer. T1 was test-first; T2 was not: its tests came after the module, and found that Redis rounds a too large `attempts` and that the shutdown hung after a lost connection. Changes of the design: `connection` takes options and not a client, because the module could not close a client when Redis is down.
- L5 (parent review): an invalid queue name of the relay was an unhandled rejection. RED: the application started. GREEN: it stops the start.
- L6 (T3): while this branch was open, `main` moved to ddd-kit 0.5. The own upgrade was dropped and `main` merged. The ADR is 0020, because the numbers before it were taken.
- L7 (verification): the first verifier stopped on a rate limit; the second one found S2 to S6 met and one blocker in S1. Fixed, each with a test that failed before: a replay in an application without the handler lost the event (`deliver` now rejects); `record` failed on errors with odd fields, so the event came back for ever; `app.close()` hung when only the main connection of the worker was accepted. Also: the queues open before the worker, so an invalid name stops the start before any job runs; the relay ends before the database closes, so it frees its entries. Left as it is and documented: a Redis that is connected and never answers has no limit of time.
- L8 (user, verbatim): "Cuando la pr pase el ci mergea y limpia". Before, the owner chose to open the pull request without the native review, whose reviewer timed out.
- L9 (CI): two causes. The close hung when a publication was sent and ioredis had already tried to reconnect: it never settles that command, and L7 had made the close wait for the relay. RED: a test that closes after a reconnection attempt. GREEN: the close rejects the publication itself. And the client of the test containers does not load on Node.js below 22.19, so the tests of `src/messaging` are left out there; the built module was checked by hand on 20.19 and 22.13.
- L10 (user, verbatim): "Tenemos que hacer la 107". Asked what happens to `connection`: "Quitarlo ya", and not the deprecated short form that the issue proposed.
- L11 (T4): RED with the new option, then GREEN. The shutdown waits for the publications in progress and not for the whole relay, because the backend does not know the relay, which sends nothing once it stops.
- L12 (T4, native review approved, and an independent verifier: S7 and S8 met): two advisory findings fixed, each with a test that failed before. The close hung when one queue rejected a publication and another never settled it. A real client was rejected with the error of the type.
- L13 (user, verbatim): "no lo marqus como breaking". The title of the pull request has no `!` and its text no footer.

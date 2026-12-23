# ADR-0005: Release 0.1.0 ships four modules

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

Release `0.1.0` ships `/logging`, `/cqrs`, `/http` and `/health`. The other modules wait in the [roadmap](../../ROADMAP.md) until they are planned.

While the version is `0.x`, any minor release may break the API, as long as the `CHANGELOG` says so.

## Context

Every HTTP application needs these four, and none of them needs a database or a broker. `/logging` goes first because it brings the execution context, which `/cqrs` and `/http` read.

## Consequences

- `0.1.0` alone does not replace the old kit: persistence, GraphQL and messaging are missing.
- Each module starts with its open questions, listed in its issue. For example, `/logging` has to choose the library behind `ILogger`.

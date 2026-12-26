---
title: Logging
owner: JSisques
sources:
  - src/logging/**
  - src/shared/tracing.ts
verified: 88e4191
status: current
---

# Logging

`LoggingModule` binds the `ILogger` port of ddd-kit to pino, and gives NestJS a logger that writes to the same place ([ADR-0007](../../decisions/0007-logging-uses-pino-without-nestjs-pino.md)). For usage and options, see [`/logging` in the README](../../../README.md#logging).

## Components (C4 level 3)

```mermaid
flowchart LR
    app["Application code"]
    nest["NestJS"]
    subgraph kit["/logging"]
        ilogger["PinoLogger<br/>token LOGGER"]
        nestlogger["NestPinoLogger"]
        write["write"]
        summarize["summarizeHttp"]
        create["createPino"]
    end
    context["ddd-kit<br/>currentExecutionContext"]
    destination["Destination<br/>(standard output by default)"]
    app -->|"Logs through ILogger"| ilogger
    nest -->|"Logs through LoggerService"| nestlogger
    ilogger --> write
    nestlogger --> write
    write -->|"Shortens requests and responses"| summarize
    write -->|"Writes with the pino of"| create
    create -->|"Adds the correlation id from"| context
    create -->|"Sends redacted JSON to"| destination
```

| Component | Responsibility | Code |
|---|---|---|
| `LoggingModule` | Global module; `forRoot` and `forRootAsync` | `src/logging/logging.module.ts` |
| `LOGGER` | Injection token, in its own file so that importing it does not load pino | `src/logging/logger.token.ts` |
| `createPino` | Level, redact paths, and the correlation id and the ids of the trace of each entry | `src/logging/create-pino.ts` |
| `PinoLogger` | `ILogger` over pino | `src/logging/pino-logger.ts` |
| `NestPinoLogger` | `LoggerService` over pino: separates the context and the stack from the arguments of NestJS | `src/logging/nest-pino-logger.ts` |
| `write` | Writes one entry, and never throws | `src/logging/write.ts` |
| `summarizeHttp` | Replaces a Node request or response with the summary of pino, without the query string of the request | `src/logging/summarize-http.ts` |

## Design notes

- **The ids win.** The correlation id, `trace_id` and `span_id` override a field of the entry with the same name (`mixinMergeStrategy` in `createPino`).
- **Losing an entry never fails the operation.** When the fields cannot be read, `write` logs the message with `fields: "[unserializable fields]"`. When the destination also throws, the entry is dropped in silence.
- **Requests are summarized, not redacted in depth.** A whole request reaches the credentials through its socket and its parser, in more places than redact paths can name.

NestJS levels map to pino as follows:

| NestJS | pino |
|---|---|
| `verbose` | `trace` |
| `debug` | `debug` |
| `log` | `info` |
| `warn` | `warn` |
| `error` | `error` |
| `fatal` | `fatal` |

## Depends on / used by

- Uses: `pino` (optional peer), `currentExecutionContext` of ddd-kit, and the ids of the trace that [tracing](../tracing/README.md) gives through `src/shared/tracing.ts`.
- [cqrs](../cqrs/README.md), [http](../http/README.md), [health](../health/README.md), [mcp](../mcp/README.md), [graphql](../graphql/README.md), [metrics](../metrics/README.md), [messaging](../messaging/README.md), [trpc](../trpc/README.md) and [grpc](../grpc/README.md) import only the `LOGGER` token, and write with the `ConsoleLogger` of ddd-kit when nothing provides it.

## See also

[What the log can still reveal](../../security/threat-model.md)

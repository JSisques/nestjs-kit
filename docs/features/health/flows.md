---
title: Health flows
owner: JSisques
sources:
  - src/health/health.module.ts
  - src/health/options.ts
verified: ece3709
status: current
---

# Flows

## Readiness

```mermaid
sequenceDiagram
    autonumber
    actor O as Orchestrator
    participant M as HealthModule
    participant A as HealthAggregator
    participant I as Indicators
    participant L as Logger
    O->>M: GET /health/ready
    alt the shutdown has started
        M-->>O: 503, no indicator runs
    else running
        opt no check is in progress
            M->>A: check()
            A->>I: check() of all, in parallel
        end
        alt all healthy
            I-->>A: healthy
            M-->>O: 200 with the status of each
        else one is unhealthy, throws or times out
            I-->>A: unhealthy
            M->>L: One warn entry per failing indicator
            M-->>O: 503 with the status of each
        end
    end
```

- Probes that overlap wait for the same check, and get its result. Its log entries are written once, with the correlation id of the probe that started it.
- Each indicator has `timeoutMs` to answer, 5000 by default. Then the `AbortSignal` that `check` receives aborts. **A check that ignores the signal keeps running**, and the next probe starts another one: at most one more call per `timeoutMs`.
- Nothing is cached: a probe that arrives after the check ends runs every indicator again.
- An application without indicators is always ready until it shuts down.

Liveness answers 200 without running anything, also during the shutdown.

## Shutdown

```mermaid
sequenceDiagram
    autonumber
    participant S as Signal
    participant N as NestJS
    participant A as HTTP adapter
    participant M as HealthModule
    actor O as Orchestrator
    S->>N: SIGTERM, with enableShutdownHooks()
    N->>A: beforeClose()
    A->>M: closing = true
    M->>A: The original beforeClose()
    O->>M: GET /health/ready
    M-->>O: 503
    N->>N: Shutdown hooks of the modules
    N->>A: Close the server
```

With a fast shutdown the server closes before any probe sees the 503. The kit adds no delay.

---
title: "ADR-0003: One package with a subpath per module"
owner: JSisques
sources:
  - package.json
  - src/index.ts
verified: c285564
status: current
---

# ADR-0003: One package with a subpath per module

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

| What | Decision |
|---|---|
| Package | A single package, `@jsisques/nestjs-kit`, with one version and one changelog |
| Modules | Each module is a subpath export (`@jsisques/nestjs-kit/logging`) and a folder in `src/` |
| Third-party libraries | Optional peer dependencies, imported only by the module that needs them |
| `@jsisques/ddd-kit`, `@nestjs/common`, `@nestjs/core` | Required peer dependencies |

## Context

ddd-kit already works this way for GraphQL and MCP ([ddd-kit ADR-0021](https://github.com/JSisques/ddd-kit/blob/main/docs/decisions/0021-graphql-and-mcp-ship-as-subpaths-with-optional-peers.md)). A monorepo with a package per module would allow separate versions, but release-please, CI and npm publishing would need configuration for each one.

ddd-kit is a peer because the application and the kit must share one copy: `instanceof` checks on exceptions and the store of the execution context break with two.

## Consequences

- An application that uses only `/logging` does not install TypeORM.
- The root entry point must not re-export a module with optional peers.
- A breaking change in one module bumps the version for everyone.

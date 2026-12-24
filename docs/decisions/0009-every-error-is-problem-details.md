---
title: "ADR-0009: Every error is Problem Details, and each module declares its statuses"
owner: JSisques
sources:
  - src/http/**
verified: c285564
status: current
---

# ADR-0009: Every error is Problem Details, and each module declares its statuses

- **Status:** Accepted
- **Date:** 2026-12-23

## Decision

`/http` registers a global filter that answers every failed HTTP request with Problem Details (RFC 9457), `HttpException`s and unknown errors included. Each module declares the HTTP status of its exception codes with `HttpErrorsModule.forFeature`, and two different statuses for one code stop the start. Validation extends the `StandardSchemaValidationPipe` of NestJS and only changes how it fails.

## Context

A client should read one error format. ddd-kit already writes it with `toProblemDetails`, and keeps the status out of the exceptions in `ErrorStatusRegistry`. NestJS 12 already validates `@Body({ schema })` with a Standard Schema.

## Consequences

- The body of an `HttpException` is no longer the one NestJS writes: its custom members are not sent.
- The application may override a status that ddd-kit ships, but two of its modules cannot disagree on a code.
- The exported pipe, without `forRoot`, needs a filter of the application: NestJS answers 500 to its exception.

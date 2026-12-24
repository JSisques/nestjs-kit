# Auth module

`/auth` connects `IAuthenticator` and `IAuthorizer` of ddd-kit to a global NestJS guard. Issue #8.
One pull request, after #48 (`setPrincipal`). Checks: test-first with `pnpm vitest run src/auth`, then `pnpm check`.

## Specs

Quoted from issue #8 and the comment of its owner:

- S1: "Connects `IAuthenticator` and `IAuthorizer` to NestJS guards, with a decorator that reads the current principal."
- S2: "Two kinds of credentials in one application: the session of the web, and a token for the MCP."
- S3: "The application provides each `IAuthenticator`. Atalaya signs in with GitHub, so it does not need the kit to ship a JWT authenticator."
- S4: "The principal says which credential was used, because the MCP and the web write to GitHub with different identities."

## Design

- `AuthModule.forRoot({ credentials: { session: { authenticator: TOKEN, cookie: 'sid' } } })`. Without `cookie`, the credential is a bearer token. The module does not start without credentials, without an authenticator, without `ContextModule`, or with two credentials in the same place.
- The guard is global, so a route without decorators needs a credential. `@Public()` opens one; `@RequirePermissions()` wins over it.
- The first credential of the request, in the order of the options, decides. If it is rejected the answer is 401: the next one is not tried.
- `@RequirePermissions(...)` asks the `IAuthorizer` under `AUTHORIZER` for all of them, those of the class included. 403 if one is missing, 500 without an authorizer.
- `@CurrentPrincipal()` and `currentPrincipal()` give `{ userId, tenantId, credential }`. The function works in the handlers of the buses and in the MCP tools too.
- `/mcp` keeps its own authentication (ADR-0013): the guard leaves it alone, and its principal has the credential `mcp`.
- Outside HTTP the guard rejects. That includes the resolvers of `/graphql`, unless they are `@Public()`.

## Tasks

- [x] T1 (S1-S4) Module, tests, README, ADR-0019, architecture docs. Inline. Branch `feat/auth`. Risk: item 2 (authentication).

## Log

- L1 (user, verbatim): "En un worktree propio tenemos que hacer esta https://github.com/JSisques/nestjs-kit/issues/8"
- L2 (T1 evidence): the spec failed first, without the module. S1 to S4 are proved by `src/auth/auth.module.spec.ts`, on Express and Fastify. `/mcp` and `/context` keep their previous tests unchanged.
- L3 (verification): the independent verifier found S1 to S4 met and no way around the guard. It found that `currentPrincipal()` was lost in event handlers when an authenticator left `tenantId` out: fixed, with a test that failed before. It also asked for the test of the permissions of a base controller.
- L4 (review): approved, with three suggestions that did not block.
- L5 (user, verbatim): "Haz las sugerencias y añadelas a la pr". Done: tests of a POST with a body and of the command and event handlers behind the guard, and no start with empty `credentials`, whose test failed before.
- L6 (merge of main): `/graphql` (#50) took ADR-0018, so this one is 0019. The rejection of resolvers is now tested with a real one.
- L7 (user, verbatim): "Aplica las sugerencias", of the second review. Done: `setPrincipal` turns a missing tenant into null, whose test failed before, and tests of an authorizer that fails and of an anonymous `/mcp` call behind a guard of the application.
- L8 (user, verbatim): "Corrige la sugerencia añadela a la pr", of the third review. Done: the 401 to a rejected cookie no longer says that the token of the request is invalid. Its test failed before.
- L9 (user, verbatim): "Corrige las sugerencias menores y añadelas a la pr", of the fourth review. Done: a test of `/health` and `/metrics` next to `AuthModule`. The claim about gateways was wrong: a probe on NestJS 12.7.6 showed that global guards run for their messages, and not for a microservice without `inheritAppConfig`. The README, the ADR and the threat model say so.
- L10 (issue #52): resolvers of `/graphql` are authenticated too, so the last point of the design no longer holds. The user decided: one authentication per request, only the field fails, `UNAUTHORIZED` and `FORBIDDEN` without a header, and no start when a `@ResolveField` has permissions that nobody would check. ADR-0019 has the reasons.

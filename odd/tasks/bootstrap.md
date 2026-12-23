# Bootstrap nestjs-kit

Define what `@jsisques/nestjs-kit` does and start the repository with the same tooling as `@jsisques/ddd-kit`.
The modules themselves are not part of this feature: each one has its own issue.

## Specs

- S1: "definir el repo y lo que va a hacer"
- S2: "ponerlo a punto y en marcha con release please ci etc etc como hicimos con ddd-kit"
- S3: "es un complemento a ddd-kit"
- S4: Buses: "Buses de ddd-kit con DI de Nest"
- S5: Packaging: "Un paquete con subpaths"
- S6: Versions: "Solo NestJS 12"
- S7: Release 0.1.0: "Logging + contexto de ejecución, CQRS, Errores HTTP + validación, Health"; the rest goes to the ROADMAP as issues.

## Tasks

- [x] T1 (S2, S5, S6) Scaffold the package, CI, CodeQL, release-please, publish and Renovate. Inline.
- [x] T2 (S1, S3-S7) README, ROADMAP, ADRs and operations docs. Inline.
- [x] T3 (S2) GitHub settings, labels and branch protection as in ddd-kit. Inline.
- [x] T4 (S7) Milestones and issues. Inline.

## Log

- L1 (user, verbatim): "La idea de este proyecto es hacer como lo que hicimos en ddd-kit pero enfocado a nestjs, es decir que todas las cosas que se suelen hacer recurrentemente en el proyecto ya lo gestionemos aqui por ejemplo modulo de logs etc etc es un complemento a ddd-kit https://github.com/JSisques/ddd-kit creo que en la carpeta padre tienes un readme explciativo, mi idea ahora es definir el repo y lo que va a hacer así como ponerlo a punto y en marcha con release please ci etc etc como hicimos con ddd-kit"
- L2 (user decisions): S4-S7, chosen from a questionnaire.
- L3: `main` starts with a minimal commit so the scaffold goes through a pull request. T1 is `d3fcaeb`; `pnpm check` passes. NestJS injects by type under Vitest 5 without another compiler.
- L4: T4 created issues #1 to #10 and the milestones "Release 0.1.0" and "Later".
- L5: Pull request #11 opened with CI and CodeQL green. Native review approved without corrections; independent verification found no blockers. T3 done: same settings and branch protection as ddd-kit.

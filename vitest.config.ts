import { defineConfig, configDefaults } from 'vitest/config';

// MikroORM needs a newer Node.js than the kit, which only asks for it from who installs it (ADR-0011).
const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
const mikroOrmRuns = major > 22 || (major === 22 && minor >= 17);
if (!mikroOrmRuns) console.warn(`Skipping src/mikro-orm: MikroORM needs Node.js >=22.17, and this is ${process.versions.node}`);

// So does OpenTelemetry (ADR-0014).
const openTelemetryRuns = major > 22 || (major === 22 && minor >= 15);
if (!openTelemetryRuns) console.warn(`Skipping src/metrics, src/tracing and the metrics tests of src/rate-limit: OpenTelemetry needs Node.js >=22.15, and this is ${process.versions.node}`);

// BullMQ runs on every Node.js of the kit, but the client of the test containers does not.
const testContainersRun = major > 22 || (major === 22 && minor >= 19);
if (!testContainersRun) console.warn(`Skipping src/messaging, src/jobs, src/typeorm, the Redis tests of src/rate-limit and the jobs, messaging and MikroORM tests of src/tracing: their tests need Node.js >=22.19, and this is ${process.versions.node}`);

export default defineConfig({
  // Vitest would load the `module` build of graphql 16 for the sources and Node.js the `main` one for the libraries,
  // and graphql rejects the types of another copy of itself.
  resolve: { alias: [{ find: /^graphql$/, replacement: 'graphql/index.js' }] },
  test: {
    include: ['src/**/*.spec.ts', 'tests/**/*.spec.ts'],
    exclude: [
      ...configDefaults.exclude,
      ...(mikroOrmRuns ? [] : ['src/mikro-orm/**']),
      ...(openTelemetryRuns ? [] : ['src/metrics/**', 'src/tracing/**', 'src/rate-limit/rate-limit.metrics.spec.ts']),
      ...(testContainersRun ? [] : ['src/messaging/**', 'src/jobs/**', 'src/typeorm/**', 'src/rate-limit/rate-limit.redis.spec.ts', 'src/tracing/tracing.jobs.spec.ts', 'src/tracing/tracing.messaging.spec.ts', 'src/tracing/tracing.mikro-orm.spec.ts']),
    ],
  },
});

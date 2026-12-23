import { defineConfig, configDefaults } from 'vitest/config';

// MikroORM needs a newer Node.js than the kit, which only asks for it from who installs it (ADR-0011).
const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
const mikroOrmRuns = major > 22 || (major === 22 && minor >= 17);
if (!mikroOrmRuns) console.warn(`Skipping src/mikro-orm: MikroORM needs Node.js >=22.17, and this is ${process.versions.node}`);

export default defineConfig({
  test: {
    include: ['src/**/*.spec.ts', 'tests/**/*.spec.ts'],
    exclude: [...configDefaults.exclude, ...(mikroOrmRuns ? [] : ['src/mikro-orm/**'])],
  },
});

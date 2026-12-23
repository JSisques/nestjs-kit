import { existsSync, readdirSync, readFileSync } from 'node:fs';

import ts from 'typescript';
import { expect, it } from 'vitest';

const src = new URL('../', import.meta.url);

// Every package that the sources reachable from `entries` import.
const packagesImportedBy = (entries: URL[]): string[] => {
  const pending = [...entries];
  const visited = new Set<string>();
  const packages = new Set<string>();
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (visited.has(file.href) || !existsSync(file)) continue;
    visited.add(file.href);
    for (const { fileName } of ts.preProcessFile(readFileSync(file, 'utf8'), true, true).importedFiles) {
      if (fileName.startsWith('.')) pending.push(new URL(fileName.replace(/\.js$/, '.ts'), file));
      else packages.add(fileName);
    }
  }
  return [...packages];
};

it('should not load pino from /cqrs', () => {
  const packages = packagesImportedBy([new URL('cqrs/index.ts', src)]);

  expect(packages).toContain('@jsisques/ddd-kit/infrastructure');
  expect(packages.filter((name) => name.startsWith('pino'))).toStrictEqual([]);
});

it('should not load pino from /http', () => {
  const packages = packagesImportedBy([new URL('http/index.ts', src)]);

  expect(packages).toContain('@jsisques/ddd-kit/transport');
  expect(packages.filter((name) => name.startsWith('pino'))).toStrictEqual([]);
});

it('should import no @nestjs/cqrs anywhere', () => {
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts'))
    .map((path) => new URL(path.replaceAll('\\', '/'), src));

  expect(packagesImportedBy(files).filter((name) => name.startsWith('@nestjs/cqrs'))).toStrictEqual([]);
});

it('should not load pino from /health', () => {
  const packages = packagesImportedBy([new URL('health/index.ts', src)]);

  expect(packages).toContain('@jsisques/ddd-kit/transport');
  expect(packages.filter((name) => name.startsWith('pino'))).toStrictEqual([]);
});

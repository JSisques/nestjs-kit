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

it.each(['index.ts', 'auth/index.ts', 'context/index.ts', 'logging/index.ts', 'cqrs/index.ts', 'http/index.ts', 'health/index.ts', 'mcp/index.ts', 'metrics/index.ts', 'messaging/index.ts', 'rate-limit/index.ts', 'tracing/index.ts'])(
  'should not load MikroORM from %s',
  (entry) => {
    const packages = packagesImportedBy([new URL(entry, src)]);

    expect(packages.filter((name) => name.startsWith('@mikro-orm'))).toStrictEqual([]);
  },
);

it('should load TypeORM only from /typeorm, without pino, MikroORM nor @nestjs/typeorm', () => {
  const entries = readdirSync(src, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !['shared', 'typeorm'].includes(entry.name))
    .map((entry) => new URL(`${entry.name}/index.ts`, src));
  const others = packagesImportedBy([new URL('index.ts', src), ...entries]);
  const own = packagesImportedBy([new URL('typeorm/index.ts', src)]);

  expect(others).toContain('@mikro-orm/core');
  expect(others).not.toContain('typeorm');
  expect(own).toContain('typeorm');
  expect(own.filter((name) => /^(pino|@mikro-orm|@nestjs\/typeorm)/.test(name))).toStrictEqual([]);
});

it('should load neither pino nor @mikro-orm/nestjs from /mikro-orm', () => {
  const packages = packagesImportedBy([new URL('mikro-orm/index.ts', src)]);

  expect(packages).toContain('@mikro-orm/core');
  expect(packages.filter((name) => name.startsWith('pino') || name === '@mikro-orm/nestjs')).toStrictEqual([]);
});

it.each(['index.ts', 'auth/index.ts', 'context/index.ts', 'logging/index.ts', 'cqrs/index.ts', 'http/index.ts', 'health/index.ts', 'mikro-orm/index.ts', 'metrics/index.ts', 'messaging/index.ts', 'rate-limit/index.ts', 'tracing/index.ts'])(
  'should not load the MCP SDK from %s',
  (entry) => {
    const packages = packagesImportedBy([new URL(entry, src)]);

    expect(packages.filter((name) => name.startsWith('@modelcontextprotocol') || name === '@jsisques/ddd-kit/mcp')).toStrictEqual([]);
  },
);

it('should not load pino from /mcp', () => {
  const packages = packagesImportedBy([new URL('mcp/index.ts', src)]);

  expect(packages).toContain('@jsisques/ddd-kit/mcp');
  expect(packages.filter((name) => name.startsWith('pino'))).toStrictEqual([]);
});

it.each(['index.ts', 'auth/index.ts', 'context/index.ts', 'logging/index.ts', 'cqrs/index.ts', 'http/index.ts', 'health/index.ts', 'mikro-orm/index.ts', 'mcp/index.ts', 'messaging/index.ts', 'rate-limit/index.ts', 'typeorm/index.ts', 'graphql/index.ts'])(
  'should not load OpenTelemetry from %s',
  (entry) => {
    const packages = packagesImportedBy([new URL(entry, src)]);

    expect(packages.filter((name) => name.startsWith('@opentelemetry'))).toStrictEqual([]);
  },
);

it('should not load pino from /metrics', () => {
  const packages = packagesImportedBy([new URL('metrics/index.ts', src)]);

  expect(packages).toContain('@opentelemetry/sdk-metrics');
  expect(packages.filter((name) => name.startsWith('pino'))).toStrictEqual([]);
});

it('should load only the API of OpenTelemetry from /tracing, without pino', () => {
  const packages = packagesImportedBy([new URL('tracing/index.ts', src)]);

  expect(packages.filter((name) => name.startsWith('@opentelemetry'))).toStrictEqual(['@opentelemetry/api']);
  expect(packages.filter((name) => name.startsWith('pino'))).toStrictEqual([]);
});

it('should not load pino from /messaging', () => {
  const packages = packagesImportedBy([new URL('messaging/index.ts', src)]);

  expect(packages).toContain('bullmq');
  expect(packages.filter((name) => name.startsWith('pino'))).toStrictEqual([]);
});

it('should load only NestJS and ddd-kit from /jobs, whatever runs the jobs', () => {
  const packages = packagesImportedBy([new URL('jobs/index.ts', src)]);

  expect(packages).toEqual(expect.arrayContaining(['@nestjs/common']));
  expect(packages.filter((name) => !/^@(nestjs\/(common|core)|jsisques\/ddd-kit\/application)$/.test(name))).toStrictEqual([]);
});

it('should load neither pino, MikroORM, TypeORM, OpenTelemetry, GraphQL, the MCP SDK, tRPC nor gRPC from /jobs/bullmq', () => {
  const packages = packagesImportedBy([new URL('jobs/bullmq/index.ts', src)]);

  expect(packages).toEqual(expect.arrayContaining(['bullmq', 'ioredis']));
  expect(
    packages.filter((name) =>
      /^(pino|@mikro-orm|typeorm|@opentelemetry|graphql|@apollo\/|@nestjs\/(apollo|graphql|microservices)|@jsisques\/ddd-kit\/(graphql|mcp|trpc|grpc)|@modelcontextprotocol|@trpc|@grpc)/.test(name),
    ),
  ).toStrictEqual([]);
});

it.each(['index.ts', 'auth/index.ts', 'context/index.ts', 'logging/index.ts', 'cqrs/index.ts', 'http/index.ts', 'health/index.ts', 'mikro-orm/index.ts', 'mcp/index.ts', 'metrics/index.ts', 'graphql/index.ts', 'tracing/index.ts'])(
  'should load neither BullMQ nor ioredis from %s',
  (entry) => {
    const packages = packagesImportedBy([new URL(entry, src)]);

    expect(packages.filter((name) => name === 'bullmq' || name === 'ioredis')).toStrictEqual([]);
  },
);

it.each([
  'index.ts',
  'auth/index.ts',
  'context/index.ts',
  'logging/index.ts',
  'cqrs/index.ts',
  'http/index.ts',
  'health/index.ts',
  'mikro-orm/index.ts',
  'mcp/index.ts',
  'metrics/index.ts',
  'messaging/index.ts',
  'rate-limit/index.ts',
  'tracing/index.ts',
])('should not load GraphQL from %s', (entry) => {
  const packages = packagesImportedBy([new URL(entry, src)]);

  expect(packages.filter((name) => /^(graphql|@apollo\/|@nestjs\/(apollo|graphql)|@jsisques\/ddd-kit\/graphql)/.test(name))).toStrictEqual([]);
});

it('should not load pino, MikroORM, OpenTelemetry nor the MCP SDK from /graphql', () => {
  const packages = packagesImportedBy([new URL('graphql/index.ts', src)]);

  expect(packages).toContain('@jsisques/ddd-kit/graphql');
  expect(packages.filter((name) => /^(pino|@mikro-orm|@opentelemetry|@modelcontextprotocol)/.test(name))).toStrictEqual([]);
});

it('should not load pino from /auth', () => {
  const packages = packagesImportedBy([new URL('auth/index.ts', src)]);

  expect(packages).toContain('@jsisques/ddd-kit/transport');
  expect(packages.filter((name) => name.startsWith('pino'))).toStrictEqual([]);
});

it('should load neither pino nor BullMQ from /rate-limit', () => {
  const packages = packagesImportedBy([new URL('rate-limit/index.ts', src)]);

  expect(packages).toContain('ioredis');
  expect(packages.filter((name) => name === 'bullmq' || name.startsWith('pino'))).toStrictEqual([]);
});

it('should load neither pino, MikroORM, OpenTelemetry, GraphQL, the MCP SDK, BullMQ nor ioredis from /trpc', () => {
  const packages = packagesImportedBy([new URL('trpc/index.ts', src)]);

  expect(packages).toContain('@trpc/server');
  expect(
    packages.filter((name) =>
      /^(pino|@mikro-orm|@opentelemetry|graphql|@apollo\/|@nestjs\/(apollo|graphql)|@jsisques\/ddd-kit\/(graphql|mcp)|@modelcontextprotocol|bullmq|ioredis)/.test(name),
    ),
  ).toStrictEqual([]);
});

it('should load tRPC only from /trpc', () => {
  const entries = readdirSync(src, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !['shared', 'trpc'].includes(entry.name))
    .map((entry) => new URL(`${entry.name}/index.ts`, src));
  const packages = packagesImportedBy([new URL('index.ts', src), ...entries]);

  expect(packages.filter((name) => name.startsWith('@trpc') || name === '@jsisques/ddd-kit/trpc')).toStrictEqual([]);
});

it('should load neither pino, MikroORM, OpenTelemetry, GraphQL, the MCP SDK, tRPC, BullMQ nor ioredis from /grpc', () => {
  const packages = packagesImportedBy([new URL('grpc/index.ts', src)]);

  expect(packages).toContain('@nestjs/microservices');
  expect(
    packages.filter((name) =>
      /^(pino|@mikro-orm|@opentelemetry|graphql($|-)|@apollo\/|@nestjs\/(apollo|graphql)|@jsisques\/ddd-kit\/(graphql|mcp|trpc)|@modelcontextprotocol|@trpc|bullmq|ioredis)/.test(name),
    ),
  ).toStrictEqual([]);
});

it('should load gRPC only from /grpc', () => {
  const entries = readdirSync(src, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !['shared', 'grpc'].includes(entry.name))
    .map((entry) => new URL(`${entry.name}/index.ts`, src));
  const packages = packagesImportedBy([new URL('index.ts', src), ...entries]);

  expect(packages.filter((name) => /^(@grpc\/|grpc-|@nestjs\/microservices|@jsisques\/ddd-kit\/grpc)/.test(name))).toStrictEqual([]);
});

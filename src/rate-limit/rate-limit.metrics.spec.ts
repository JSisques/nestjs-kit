import 'reflect-metadata';

import { Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { MetricsModule } from '../metrics/index.js';
import { RateLimitModule } from './index.js';

@Module({ imports: [RateLimitModule.forRoot({ limit: 1, windowMs: 60_000 }), MetricsModule.forRoot({ allowAnonymous: true })] })
class AppModule {}

describe.each([
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
])('RateLimitModule with MetricsModule on %s', (_name, adapter) => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('should never limit nor count the metrics', async () => {
    app = await NestFactory.create(AppModule, adapter(), { logger: false, abortOnError: false });
    await app.listen(0, '127.0.0.1');
    const url = await app.getUrl();
    const status = async (path: string) => {
      const response = await fetch(`${url}${path}`);
      await response.text();
      return response.status;
    };

    expect([await status('/metrics'), await status('/metrics')]).toStrictEqual([200, 200]);
    expect([await status('/nowhere'), await status('/nowhere')]).toStrictEqual([404, 429]);
    expect([await status('/metrics'), await status('/metrics')]).toStrictEqual([200, 200]);
  });
});

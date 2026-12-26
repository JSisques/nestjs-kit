import 'reflect-metadata';

import { Query, type IQueryHandler } from '@jsisques/ddd-kit/application';
import type { IMcpTool } from '@jsisques/ddd-kit/mcp';
import { Controller, Get, Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Query as GraphqlQuery, Resolver } from '@nestjs/graphql';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { CqrsModule, QueryHandler } from '../cqrs/index.js';
import { GraphqlModule } from '../graphql/index.js';
import { HttpErrorsModule } from '../http/index.js';
import { McpModule, McpTool } from '../mcp/index.js';
import { RateLimitModule } from './index.js';

const ran: string[] = [];

@Controller('orders')
class OrderController {
  @Get()
  list() {
    ran.push('rest');
    return [];
  }
}

@Resolver()
class OrderResolver {
  @GraphqlQuery(() => Boolean)
  first(): boolean {
    ran.push('first');
    return true;
  }

  @GraphqlQuery(() => Boolean)
  second(): boolean {
    ran.push('second');
    return true;
  }
}

class Count extends Query<number> {}

@QueryHandler(Count)
class CountHandler implements IQueryHandler<Count> {
  async execute(): Promise<number> {
    ran.push('tool');
    return 1;
  }
}

@McpTool()
class CountTool implements IMcpTool {
  readonly name = 'count';
  readonly description = 'Counts';
  createMessage(): Count {
    return new Count();
  }
}

@Module({
  imports: [
    HttpErrorsModule.forRoot(),
    RateLimitModule.forRoot({ limit: 3, windowMs: 60_000 }),
    CqrsModule.forRoot({ observability: false }),
    GraphqlModule.forRoot({ autoSchemaFile: true, maxComplexity: 100 }),
    McpModule.forRoot({ server: { name: 'shop', version: '1' }, allowAnonymous: true }),
  ],
  controllers: [OrderController],
  providers: [OrderResolver, CountHandler, CountTool],
})
class AppModule {}

describe.each([
  ['Express', () => new ExpressAdapter()],
  ['Fastify', () => new FastifyAdapter()],
])('RateLimitModule over REST, GraphQL and MCP on %s', (_name, adapter) => {
  let app: INestApplication | undefined;
  let url: string;

  const start = async () => {
    app = await NestFactory.create(AppModule, adapter(), { logger: false, abortOnError: false });
    await app.listen(0, '127.0.0.1');
    url = await app.getUrl();
  };

  const post = async (path: string, body: unknown) => {
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    const response = await fetch(`${url}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: response.status, headers: response.headers, body: await response.text() };
  };

  const rest = async () => {
    const response = await fetch(`${url}/orders`);
    await response.text();
    return response.status;
  };
  const graphql = () => post('/graphql', { query: '{ first second }' });
  const mcp = () => post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'count', arguments: {} } });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    ran.length = 0;
  });

  it('should share one count, in which each request counts once', async () => {
    await start();

    expect((await graphql()).status).toBe(200);
    expect((await mcp()).status).toBe(200);
    expect(await rest()).toBe(200);
    expect(ran).toStrictEqual(['first', 'second', 'tool', 'rest']);
    ran.length = 0;

    for (const send of [graphql, mcp]) {
      const { status, headers, body } = await send();
      expect(status).toBe(429);
      expect(headers.get('content-type')).toContain('application/problem+json');
      expect(headers.get('retry-after')).toMatch(/^\d+$/);
      expect(JSON.parse(body)).toMatchObject({ status: 429, detail: 'Too many requests' });
    }
    expect(await rest()).toBe(429);
    expect(ran).toStrictEqual([]);
  });
});

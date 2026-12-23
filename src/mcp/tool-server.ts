import type { IncomingHttpHeaders } from 'node:http';

import { currentExecutionContext, type ICommandBus, type IExecutionContext, type ILogger, type IQueryBus } from '@jsisques/ddd-kit/application';
import { ConsoleLogger } from '@jsisques/ddd-kit/infrastructure';
import { McpToolRegistry, registerMcpTools, type IMcpTool } from '@jsisques/ddd-kit/mcp';
import { ErrorStatusRegistry, toProblemDetails } from '@jsisques/ddd-kit/transport';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { CancelledNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { Inject, type OnModuleInit } from '@nestjs/common';
import { DiscoveryService, ModuleRef } from '@nestjs/core';

import { COMMAND_BUS, QUERY_BUS } from '../cqrs/tokens.js';
import { ErrorStatuses } from '../http/error-statuses.js';
import { LOGGER } from '../logging/logger.token.js';
import { assertSingleton } from '../shared/assert-singleton.js';
import { findProvider } from '../shared/find-provider.js';
import { MCP_TOOL } from './mcp-tool.decorator.js';
import { OPTIONS, type IMcpOptions } from './options.js';

// The client gets a generic message from 500 on, so without this the cause would be lost.
class LoggedToolRegistry extends McpToolRegistry {
  constructor(
    commands: ICommandBus,
    queries: IQueryBus,
    private readonly statuses: ErrorStatusRegistry,
    private readonly logger: ILogger,
  ) {
    super(commands, queries);
  }

  override async dispatch(name: string, input: unknown, context?: IExecutionContext): Promise<string> {
    try {
      return await super.dispatch(name, input, context);
    } catch (error) {
      if (toProblemDetails(error, { registry: this.statuses }).status >= 500) {
        const correlationId = currentExecutionContext()?.correlationId;
        this.logger.log('error', 'MCP tool failed', { tool: name, error, correlationId });
      }
      throw error;
    }
  }
}

/** Finds the tools of the application and answers the messages of MCP with them. */
export class ToolServer implements OnModuleInit {
  private statuses = new ErrorStatusRegistry();
  private registry!: McpToolRegistry;

  constructor(
    @Inject(OPTIONS) private readonly options: IMcpOptions,
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(COMMAND_BUS) private readonly commands: ICommandBus,
    @Inject(QUERY_BUS) private readonly queries: IQueryBus,
  ) {}

  onModuleInit(): void {
    this.statuses = findProvider<ErrorStatuses>(this.moduleRef, ErrorStatuses)?.registry ?? this.statuses;
    const logger = findProvider<ILogger>(this.moduleRef, LOGGER) ?? new ConsoleLogger();
    this.registry = new LoggedToolRegistry(this.commands, this.queries, this.statuses, logger);

    const registered = new Set<object>();
    for (const wrapper of this.discovery.getProviders()) {
      const instance = wrapper.instance as IMcpTool | null | undefined;
      if (typeof instance !== 'object' || instance === null || registered.has(instance)) continue;
      const type: unknown = instance.constructor;
      if (typeof type !== 'function' || !Reflect.getMetadata(MCP_TOOL, type)) continue;

      assertSingleton(wrapper, type.name, 'an MCP tool', 'MCP tools must be singletons.');
      registered.add(instance);
      this.registry.register(instance);
    }
  }

  async handle(headers: IncomingHttpHeaders, body: unknown): Promise<Response> {
    // One of each per request: without sessions, the SDK does not let requests share them.
    const { name, version } = this.options.server;
    const server = new Server({ name, version }, { capabilities: { tools: {} } });
    // The SDK never answers a cancelled request, and its JSON mode waits for every answer of a batch: the POST would hang.
    server.setNotificationHandler(CancelledNotificationSchema, () => {});
    registerMcpTools(this.registry, server, this.statuses);
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport as Transport);

    // The headers that the transport reads. The URL is required but not used.
    const read = new Headers();
    for (const header of ['accept', 'content-type', 'mcp-protocol-version']) {
      const value = headers[header];
      if (typeof value === 'string') read.set(header, value);
    }
    return transport.handleRequest(new Request('http://localhost/', { method: 'POST', headers: read }), { parsedBody: body });
  }
}

import type { IncomingHttpHeaders } from 'node:http';

import { currentExecutionContext, type ICommandBus, type IExecutionContext, type ILogger, type IQueryBus } from '@jsisques/ddd-kit/application';
import { ConsoleLogger } from '@jsisques/ddd-kit/infrastructure';
import { McpToolRegistry, registerMcpTools, type IMcpTool } from '@jsisques/ddd-kit/mcp';
import { ErrorStatusRegistry, ForbiddenException, toProblemDetails, UnauthenticatedException, type IAuthorizer } from '@jsisques/ddd-kit/transport';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { CancelledNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { Inject, type OnModuleInit } from '@nestjs/common';
import { DiscoveryService, ModuleRef, Reflector } from '@nestjs/core';

import { COMMAND_BUS, QUERY_BUS } from '../cqrs/tokens.js';
import { ErrorStatuses } from '../http/error-statuses.js';
import { LOGGER } from '../logging/logger.token.js';
import { assertSingleton } from '../shared/assert-singleton.js';
import { findProvider } from '../shared/find-provider.js';
import { AUTHORIZER, PERMISSIONS } from '../shared/permissions.js';
import { MCP_TOOL } from './mcp-tool.decorator.js';
import { OPTIONS, type IMcpOptions } from './options.js';

/** Checks the permissions of each tool before it runs, and logs its unexpected failures. */
class ToolRegistry extends McpToolRegistry {
  private readonly permissions = new Map<string, readonly string[]>();

  constructor(
    commands: ICommandBus,
    queries: IQueryBus,
    private readonly statuses: ErrorStatusRegistry,
    private readonly logger: ILogger,
    private readonly authorizer: IAuthorizer | undefined,
  ) {
    super(commands, queries);
  }

  override register<TResult>(tool: IMcpTool<TResult>): void {
    super.register(tool);
    // `createMessage` too: @RequirePermissions compiles on it, and nothing would say that it is ignored.
    const permissions = new Reflector().getAllAndMerge<string[]>(PERMISSIONS, [tool.constructor, tool.createMessage]);
    if (permissions.length > 0 && !this.authorizer) {
      throw new Error(`McpModule: ${tool.constructor.name} has @RequirePermissions. Provide an IAuthorizer under AUTHORIZER.`);
    }
    this.permissions.set(tool.name, permissions);
  }

  override async dispatch(name: string, input: unknown, context?: IExecutionContext): Promise<string> {
    try {
      await this.authorize(this.permissions.get(name) ?? []);
      return await super.dispatch(name, input, context);
    } catch (error) {
      // The client gets a generic message from 500 on, so without this the cause would be lost.
      if (toProblemDetails(error, { registry: this.statuses }).status >= 500) {
        const correlationId = currentExecutionContext()?.correlationId;
        this.logger.log('error', 'MCP tool failed', { tool: name, error, correlationId });
      }
      throw error;
    }
  }

  private async authorize(permissions: readonly string[]): Promise<void> {
    if (permissions.length === 0) return;
    // Of the context and not of the token: a global guard may have set the user of an anonymous request.
    const { userId, tenantId = null } = currentExecutionContext() ?? {};
    if (!userId) throw new UnauthenticatedException();
    for (const permission of permissions) {
      if (!(await this.authorizer?.can(userId, tenantId, permission))) throw new ForbiddenException();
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
    const authorizer = findProvider<IAuthorizer>(this.moduleRef, AUTHORIZER);
    this.registry = new ToolRegistry(this.commands, this.queries, this.statuses, logger, authorizer);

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

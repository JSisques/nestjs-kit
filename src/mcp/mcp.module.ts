import { Controller, Module, type DynamicModule } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';

import { McpEndpoint } from './mcp-endpoint.js';
import { BaseMcpController } from './mcp.controller.js';
import { OPTIONS, type IMcpOptions } from './options.js';
import { ToolServer } from './tool-server.js';

/** Serves the tools of the application over MCP. Import `forRoot` once, in the root module, next to `CqrsModule`. */
@Module({})
export class McpModule {
  static forRoot(options: IMcpOptions): DynamicModule {
    // A class per call: the path of a controller is in the metadata of its class.
    @Controller(options.path ?? '/mcp')
    class McpController extends BaseMcpController {}

    return {
      module: McpModule,
      imports: [DiscoveryModule],
      controllers: [McpController],
      providers: [{ provide: OPTIONS, useValue: options }, McpEndpoint, ToolServer],
    };
  }
}

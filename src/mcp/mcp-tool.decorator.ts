import type { IMcpTool } from '@jsisques/ddd-kit/mcp';
import { SetMetadata } from '@nestjs/common';

export const MCP_TOOL = Symbol('MCP_TOOL');

/** Marks a provider that the MCP server offers as a tool. */
export function McpTool(): <TResult>(target: new (...args: never[]) => IMcpTool<TResult>) => void {
  return SetMetadata(MCP_TOOL, true);
}

export const OPTIONS = Symbol('MCP_OPTIONS');

export interface IMcpOptions {
  /** The name and version that the clients see. */
  readonly server: { readonly name: string; readonly version: string };
  /** `/mcp` by default. */
  readonly path?: string;
  /** Runs a request without credentials as anonymous. Without it, the application has to provide an `AUTHENTICATOR`. */
  readonly allowAnonymous?: boolean;
  /** Origins of the web pages that may call the server, such as `https://app.example`. None by default. */
  readonly allowedOrigins?: readonly string[];
}

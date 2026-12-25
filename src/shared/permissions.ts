/** Metadata of the permissions that a route, a resolver, an MCP tool or its class asks for. */
export const PERMISSIONS = Symbol('PERMISSIONS');

/** Injection token of the `IAuthorizer` of ddd-kit, which the application provides to use `@RequirePermissions`. */
export const AUTHORIZER = Symbol('AUTHORIZER');

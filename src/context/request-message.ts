import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingHttpHeaders } from 'node:http';

import { currentExecutionContext, currentHandledMessage, type IExecutionContext, type IHandledMessage } from '@jsisques/ddd-kit/application';
import { toAuthContext, type IPrincipal } from '@jsisques/ddd-kit/transport';

/** The user of the current request, and what proved who they are. */
export interface ICurrentPrincipal extends IPrincipal {
  /** The name of the credential, such as `session` or `mcp`. Null when `setPrincipal` got none. */
  readonly credential: string | null;
}

// Apart from the execution context, which has no place for the credential and which each bus replaces.
const requests = new AsyncLocalStorage<{ principal: ICurrentPrincipal | undefined }>();

/** The message that a request runs in. Its context is replaced once the request is authenticated. */
export class RequestMessage implements IHandledMessage {
  readonly messageId = null;
  principal: ICurrentPrincipal | undefined;

  constructor(
    public context: IExecutionContext,
    readonly headers: IncomingHttpHeaders,
  ) {}
}

/** Runs `fn` with the principal of `request`, which can be set later. */
export const runWithPrincipal = <T>(request: { principal: ICurrentPrincipal | undefined }, fn: () => T): T => requests.run(request, fn);

/**
 * Sets the user and tenant of the current request. Call it once the request is authenticated, such as in a guard:
 * what runs after it in the request reads them from `currentExecutionContext()`.
 * `credential` names what proved the user, for `currentPrincipal()` of `/auth`.
 */
export function setPrincipal(principal: IPrincipal & { readonly credential?: string | null }): void {
  const message = currentHandledMessage();
  // The message of a command, query or event belongs to its bus, which already chose who it runs as.
  if (!(message instanceof RequestMessage)) {
    throw new Error('setPrincipal: call it in a request that ContextModule opened, outside the handlers of commands, queries and events.');
  }
  // The buses turn a missing tenant into null, and currentPrincipal() compares both.
  const current = { userId: principal.userId, tenantId: principal.tenantId ?? null, credential: principal.credential ?? null };
  message.context = { ...message.context, ...toAuthContext(current) };
  message.principal = current;
}

/**
 * The principal of the current request, also in the handlers of the commands, queries and events that it sends.
 * Undefined without an authenticated request, and in a message that runs as another user.
 */
export function currentPrincipal(): ICurrentPrincipal | undefined {
  const principal = requests.getStore()?.principal;
  const context = currentExecutionContext();
  return principal && context?.userId === principal.userId && context.tenantId === principal.tenantId ? principal : undefined;
}

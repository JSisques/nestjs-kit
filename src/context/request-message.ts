import { currentHandledMessage, type IExecutionContext, type IHandledMessage } from '@jsisques/ddd-kit/application';
import { toAuthContext, type IPrincipal } from '@jsisques/ddd-kit/transport';

/** The message that a request runs in. Its context is replaced once the request is authenticated. */
export class RequestMessage implements IHandledMessage {
  readonly messageId = null;

  constructor(public context: IExecutionContext) {}
}

/**
 * Sets the user and tenant of the current request. Call it once the request is authenticated, such as in a guard:
 * what runs after it in the request reads them from `currentExecutionContext()`.
 */
export function setPrincipal(principal: IPrincipal): void {
  const message = currentHandledMessage();
  // The message of a command, query or event belongs to its bus, which already chose who it runs as.
  if (!(message instanceof RequestMessage)) {
    throw new Error('setPrincipal: call it in a request that ContextModule opened, outside the handlers of commands, queries and events.');
  }
  message.context = { ...message.context, ...toAuthContext(principal) };
}

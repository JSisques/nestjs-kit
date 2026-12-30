import type { ServerWritableStream } from '@grpc/grpc-js';
import { HttpException, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Observable } from 'rxjs';

import { currentPrincipal } from '../context/request-message.js';
import { clientAddress } from '../shared/client-address.js';

type Stream = Pick<ServerWritableStream<unknown, unknown>, 'cancelled' | 'getPath' | 'getPeer' | 'once'>;

/**
 * Limits the streams that each client has open in this instance.
 * An interceptor of NestJS, which runs after every guard and before the handler: the user is known by then.
 */
export class OpenStreamsInterceptor implements NestInterceptor {
  private readonly counts = new Map<string, number>();

  /** `streamPaths` are the methods that answer with a stream: grpc-js gives the same call to a stream of the client with one answer. */
  constructor(
    private readonly maxStreams: number,
    private readonly streamPaths: ReadonlySet<string>,
  ) {
    // Anything else, such as the NaN of a variable that is not set, would remove the limit.
    if (!Number.isSafeInteger(maxStreams) || maxStreams <= 0) throw new TypeError('connectGrpc: maxStreams must be an integer > 0');
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    // The last argument of a handler, but the only one of a @GrpcStreamCall.
    const call = context.getArgs<unknown[]>().find((arg) => typeof (arg as Partial<Stream> | null)?.getPath === 'function') as Stream;
    if (this.streamPaths.has(call.getPath())) this.open(call);
    return next.handle();
  }

  private open(stream: Stream): void {
    // The client left while a guard ran: `cancelled` will not fire again.
    if (stream.cancelled) return;
    const principal = currentPrincipal();
    // The peer is the address and its port, which is another one in each connection.
    const client = JSON.stringify(
      principal ? ['user', principal.userId, principal.tenantId] : ['ip', clientAddress(stream.getPeer().replace(/:\d+$/, ''))],
    );
    const count = this.counts.get(client) ?? 0;
    if (count >= this.maxStreams) throw new HttpException('Too many streams', 429);
    this.counts.set(client, count + 1);
    // grpc-js emits it however the call ends, once its status is sent or its connection closes.
    stream.once('cancelled', () => {
      const left = this.counts.get(client)! - 1;
      if (left > 0) this.counts.set(client, left);
      else this.counts.delete(client);
    });
  }
}

import { status as GrpcStatus, type Server, type ServerUnaryCall, type ServerWritableStream, type sendUnaryData } from '@grpc/grpc-js';
import type { service as healthService } from 'grpc-health-check';

import type { HealthModule } from '../health/health.module.js';

type ServingStatus = 'SERVING' | 'NOT_SERVING' | 'SERVICE_UNKNOWN';
interface IHealthRequest {
  readonly service: string;
}
interface IHealthResponse {
  readonly status: ServingStatus;
}
type Watcher = ServerWritableStream<IHealthRequest, IHealthResponse>;

const WATCH_INTERVAL_MS = 5_000;

/**
 * `grpc.health.v1.Health` over the readiness of `HealthModule`. The implementation of `grpc-health-check` only answers
 * a status that it was given before, so just its definition is used.
 */
export class GrpcHealth {
  /** What each open call was last told. */
  private readonly watchers = new Map<Watcher, ServingStatus | undefined>();
  private services: ReadonlySet<string> = new Set();
  private timer: NodeJS.Timeout | undefined;
  private closing = false;

  constructor(
    private readonly health: HealthModule,
    private readonly definition: typeof healthService,
  ) {}

  /** `services` are those of the application: each one has the health of the whole, whose name is empty. */
  addToServer(server: Server, services: readonly string[]): void {
    this.services = new Set(['', ...services]);
    server.addService(this.definition, {
      check: (call: ServerUnaryCall<IHealthRequest, IHealthResponse>, callback: sendUnaryData<IHealthResponse>) => {
        const { service } = call.request;
        if (!this.services.has(service)) return callback({ code: GrpcStatus.NOT_FOUND, details: 'Unknown service' });
        void this.status().then((status) => callback(null, { status }));
      },
      list: (_call: unknown, callback: sendUnaryData<{ statuses: Record<string, IHealthResponse> }>) => {
        void this.status().then((status) =>
          callback(null, { statuses: Object.fromEntries([...this.services].map((name) => [name, { status }])) }),
        );
      },
      watch: (call: Watcher) => void this.watch(call),
    });
  }

  /** Tells the watchers, and ends their calls: they would hold the shutdown until its limit. */
  close(): void {
    this.closing = true;
    clearInterval(this.timer);
    for (const call of this.watchers.keys()) {
      this.tell(call, 'NOT_SERVING');
      call.end();
    }
    this.watchers.clear();
  }

  private async status(): Promise<ServingStatus> {
    const { status } = await this.health.checkReadiness();
    return this.closing || status === 'unhealthy' ? 'NOT_SERVING' : 'SERVING';
  }

  private watch(call: Watcher): void {
    if (this.closing) {
      call.write({ status: 'NOT_SERVING' });
      call.end();
      return;
    }
    this.watchers.set(call, undefined);
    call.on('cancelled', () => {
      this.watchers.delete(call);
      if (this.watchers.size > 0) return;
      clearInterval(this.timer);
      this.timer = undefined;
    });
    // One timer for every watcher: they need no credentials, so each one must not add checks of its own.
    this.timer ??= setInterval(() => void this.tellWatchers(), WATCH_INTERVAL_MS);
    void this.tellWatchers();
  }

  private async tellWatchers(): Promise<void> {
    const status = await this.status();
    for (const call of this.watchers.keys()) {
      // The protocol keeps the call of a service that it does not know open.
      this.tell(call, this.services.has(call.request.service) ? status : 'SERVICE_UNKNOWN');
    }
  }

  private tell(call: Watcher, status: ServingStatus): void {
    if (this.watchers.get(call) === status) return;
    this.watchers.set(call, status);
    call.write({ status });
  }
}

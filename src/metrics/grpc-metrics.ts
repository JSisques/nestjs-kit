import type { Meter } from '@opentelemetry/api';

import type { RecordGrpcCall } from '../shared/grpc-calls.js';

/** Records the duration of the gRPC calls, with the names of the OpenTelemetry conventions. */
export function grpcCallRecorder(meter: Meter): RecordGrpcCall {
  const histogram = meter.createHistogram('rpc.server.call.duration', {
    unit: 's',
    advice: { explicitBucketBoundaries: [0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60] },
  });
  return (seconds, method, status) =>
    histogram.record(seconds, { 'rpc.system.name': 'grpc', 'rpc.method': method, 'rpc.status_code': status });
}

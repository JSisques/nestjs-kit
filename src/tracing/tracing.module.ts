import { Module } from '@nestjs/common';

import { installTracing } from '../shared/tracing.js';
import { openTelemetryTracing } from './open-telemetry-tracing.js';

/**
 * Traces the buses, the outbox, the consumers and the logs with the OpenTelemetry SDK that the
 * application starts. Import it once, in the root module.
 */
@Module({})
export class TracingModule {
  constructor() {
    installTracing(openTelemetryTracing);
  }
}

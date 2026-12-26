import { currentExecutionContext } from '@jsisques/ddd-kit/application';
import { pino, type Logger } from 'pino';

import { traceIds } from '../shared/tracing.js';
import type { ILoggingOptions } from './logging-options.js';

// Node delivers header names in lower case, and redact paths are case-sensitive.
const CREDENTIAL_PATHS = [
  ...['authorization', 'cookie', 'set-cookie'].flatMap((header) =>
    ['', 'headers', '*.headers'].map((parent) => `${parent}["${header}"]`),
  ),
  // A Node request also holds its headers in a list, where a path cannot tell one from another.
  'rawHeaders',
  '*.rawHeaders',
];

export function createPino({ level = 'info', redact = [], destination }: ILoggingOptions): Logger {
  return pino(
    {
      level,
      redact: [...CREDENTIAL_PATHS, ...redact],
      mixin: () => {
        const correlationId = currentExecutionContext()?.correlationId;
        return { ...(correlationId === undefined ? {} : { correlationId }), ...traceIds() };
      },
      // By default the fields of the entry win over the mixin.
      mixinMergeStrategy: (fields, mixin) => ({ ...fields, ...mixin }),
    },
    destination,
  );
}

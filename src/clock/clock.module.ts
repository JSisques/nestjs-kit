import { SystemClock } from '@jsisques/ddd-kit/infrastructure';
import { Global, Module } from '@nestjs/common';

import { CLOCK } from './tokens.js';

/** Provides the clock of the system to every module. Import it once, in the root module. */
@Global()
@Module({
  providers: [{ provide: CLOCK, useClass: SystemClock }],
  exports: [CLOCK],
})
export class ClockModule {}

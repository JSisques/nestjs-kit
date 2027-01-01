import 'reflect-metadata';

import { Command, type IClock, type ICommandBus, type ICommandHandler, type ILogger } from '@jsisques/ddd-kit/application';
import { FixedClock, SystemClock } from '@jsisques/ddd-kit/infrastructure';
import { Inject, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { expect, it, vi } from 'vitest';

import { COMMAND_BUS, CommandHandler, CqrsModule, LOGGER } from '../cqrs/index.js';
import { CLOCK, ClockModule } from './index.js';

class Orders {
  constructor(@Inject(CLOCK) readonly clock: IClock) {}
}

// It does not import `ClockModule`: only the root module does.
@Module({ providers: [Orders] })
class OrdersModule {}

it('should give a SystemClock to a provider of any module', async () => {
  const app = await Test.createTestingModule({ imports: [ClockModule, OrdersModule] }).compile();

  expect(app.get(Orders, { strict: false }).clock).toBeInstanceOf(SystemClock);
});

it('should let a test replace the clock with a fixed one', async () => {
  const now = new Date('2026-01-01T00:00:00Z');
  const app = await Test.createTestingModule({ imports: [ClockModule, OrdersModule] })
    .overrideProvider(CLOCK)
    .useValue(new FixedClock(now))
    .compile();

  expect(app.get(Orders, { strict: false }).clock.now()).toStrictEqual(now);
});

class Wait extends Command<void> {}

@CommandHandler(Wait)
class WaitHandler implements ICommandHandler<Wait> {
  readonly execute = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
}

it('should not change how CqrsModule measures the handlers', async () => {
  const log = vi.fn<ILogger['log']>();
  const app = await Test.createTestingModule({
    imports: [ClockModule, CqrsModule.forRoot()],
    providers: [WaitHandler, { provide: LOGGER, useValue: { log } }],
  })
    .overrideProvider(CLOCK)
    .useValue(new FixedClock(new Date('2026-01-01T00:00:00Z')))
    .compile();
  await app.init();

  await app.get<ICommandBus>(COMMAND_BUS).dispatch(new Wait());
  await app.close();

  expect(log).toHaveBeenCalledOnce();
  expect(log.mock.calls[0]?.[2]?.durationMilliseconds).toBeGreaterThan(0);
});

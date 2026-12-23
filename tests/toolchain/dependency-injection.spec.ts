import 'reflect-metadata';

import { Injectable } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { expect, it } from 'vitest';

@Injectable()
class Greeter {
  greet(): string {
    return 'hello';
  }
}

@Injectable()
class Consumer {
  constructor(readonly greeter: Greeter) {}
}

it('should inject a provider by its type, without @Inject', async () => {
  const module = await Test.createTestingModule({ providers: [Greeter, Consumer] }).compile();

  expect(module.get(Consumer).greeter.greet()).toBe('hello');
});

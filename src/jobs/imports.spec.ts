import { beforeEach, expect, it, vi } from 'vitest';

const ioredis = vi.fn(() => ({}));
const bullmq = vi.fn(() => ({}));

beforeEach(() => {
  vi.resetModules();
  vi.doMock('bullmq', bullmq);
  vi.doMock('ioredis', ioredis);
});

it.each([
  ['redis', { type: 'redis' }],
  ['postgres', { type: 'postgres' }],
] as const)('should load no library of the %s backend before the application starts', async (_name, backend) => {
  const { JobsModule } = await import('./index.js');
  JobsModule.forRoot({ backend, prefix: 'jobs' });

  expect(bullmq).not.toHaveBeenCalled();
  expect(ioredis).not.toHaveBeenCalled();
});

it('should not load ioredis with postgres', async () => {
  vi.doUnmock('bullmq');

  await import('./bullmq/postgres-backend.js');

  expect(ioredis).not.toHaveBeenCalled();
});

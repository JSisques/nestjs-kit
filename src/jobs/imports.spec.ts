import { expect, it, vi } from 'vitest';

it('should load the libraries of a backend only when the application chooses it', async () => {
  const load = vi.fn(() => ({}));
  vi.doMock('bullmq', load);
  vi.doMock('ioredis', load);

  const { JobsModule } = await import('./index.js');
  JobsModule.forRoot({ backend: { type: 'redis' }, prefix: 'jobs' });

  expect(load).not.toHaveBeenCalled();
});

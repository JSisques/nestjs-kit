import { expect, it, vi } from 'vitest';

it('should load the libraries of a backend only when the application chooses it', async () => {
  const load = vi.fn(() => ({}));
  vi.doMock('bullmq', load);
  vi.doMock('ioredis', load);

  const { MessagingModule } = await import('./index.js');
  MessagingModule.forRoot({ backend: { type: 'redis' } });

  expect(load).not.toHaveBeenCalled();
});

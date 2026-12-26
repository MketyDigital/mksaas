/** @jest-environment node */
import type { Database } from '@/shared/db';
import type { JobHandler } from '@/shared/infrastructure/job-consumer';

import { withStudioMediaCancellation } from './studio-media-cancellation';

function database(cancelled: Date | null) {
  const limit = jest.fn().mockResolvedValue([{ cancelled }]);
  const where = jest.fn(() => ({ limit }));
  const from = jest.fn(() => ({ where }));
  return { select: jest.fn(() => ({ from })) } as unknown as Pick<Database, 'select'>;
}

test('fences cancelled work before calling the underlying handler', async () => {
  const handler = jest.fn().mockResolvedValue('completed') as JobHandler;
  const wrapped = withStudioMediaCancellation(database(new Date()), handler) as JobHandler;
  const job = { id: 'job' } as Parameters<JobHandler>[0];
  await expect(wrapped(job, new AbortController().signal, new Map())).resolves.toBe('unknown');
  expect(handler).not.toHaveBeenCalled();
});

test('passes an active job to its handler', async () => {
  const handler = jest.fn().mockResolvedValue('completed') as JobHandler;
  const wrapped = withStudioMediaCancellation(database(null), handler) as JobHandler;
  const job = { id: 'job' } as Parameters<JobHandler>[0];
  await expect(wrapped(job, new AbortController().signal, new Map())).resolves.toBe('completed');
  expect(handler).toHaveBeenCalledTimes(1);
});

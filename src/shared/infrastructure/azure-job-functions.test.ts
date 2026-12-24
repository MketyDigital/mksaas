/** @jest-environment node */

import type { app, InvocationContext, Timer } from '@azure/functions';

import { registerSharedJobTriggers } from '../../../workers/shared-jobs/src/triggers';

function fixture() {
  const storageQueue = jest.fn<ReturnType<typeof app.storageQueue>, Parameters<typeof app.storageQueue>>();
  const timer = jest.fn<ReturnType<typeof app.timer>, Parameters<typeof app.timer>>();
  const worker = {
    consume: jest.fn().mockResolvedValue('invalid-message'),
    relay: jest.fn().mockResolvedValue({ sent: 0, attempted: 1 }),
    recover: jest.fn().mockResolvedValue({ expiredJobs: 1, accountingRequests: 1, finalizedJobs: 0 }),
  };
  const context = { warn: jest.fn(), log: jest.fn() } as unknown as InvocationContext;
  return { storageQueue, timer, worker, context };
}

it('only registers recovery when product handlers are absent', async () => {
  const { storageQueue, timer, worker, context } = fixture();
  registerSharedJobTriggers({ storageQueue, timer }, worker, 'shared-jobs', false);
  expect(storageQueue).not.toHaveBeenCalled();
  expect(timer.mock.calls.map(([name]) => name)).toEqual(['recoverSharedJobs']);
  await timer.mock.calls[0][1].handler({} as Timer, context);
  expect(worker.recover).toHaveBeenCalledWith(20);
});

it('uses the Azure queue binding, surfaces database failures, and relays bounded batches', async () => {
  const { storageQueue, timer, worker, context } = fixture();
  registerSharedJobTriggers({ storageQueue, timer }, worker, 'shared-jobs', true);
  const [name, queue] = storageQueue.mock.calls[0];
  expect(name).toBe('consumeSharedJob');
  expect(queue).toMatchObject({ queueName: 'shared-jobs', connection: 'MKETY_SHARED_JOB_STORAGE' });
  const delivery = { version: 1, jobId: 'fixture' };
  await queue.handler(delivery, context);
  expect(worker.consume).toHaveBeenCalledWith(delivery, expect.any(AbortSignal));
  expect(context.warn).toHaveBeenCalledWith('Ignored malformed shared job message.');
  worker.consume.mockRejectedValueOnce(new Error('database unavailable'));
  await expect(queue.handler(delivery, context)).rejects.toThrow('database unavailable');
  expect(timer.mock.calls.map(([name]) => name)).toEqual(['relaySharedJobs', 'recoverSharedJobs']);
  await timer.mock.calls[0][1].handler({} as Timer, context);
  expect(worker.relay).toHaveBeenCalledWith(20);
});

it('registers sandbox recovery independently of execution handlers', async () => {
  const { storageQueue, timer, worker, context } = fixture();
  const recover = jest.fn().mockResolvedValue({ sandboxRevoked: 1, sandboxHeld: 1 });
  registerSharedJobTriggers({ storageQueue, timer }, worker, 'shared-jobs', false, recover);
  expect(storageQueue).not.toHaveBeenCalled();
  expect(timer.mock.calls.map(([name]) => name)).toEqual(['recoverWorkspaceSandboxes', 'recoverSharedJobs']);
  expect(timer.mock.calls[0][1]).toMatchObject({ useMonitor: true });
  await timer.mock.calls[0][1].handler({} as Timer, context);
  expect(recover).toHaveBeenCalledWith(expect.any(AbortSignal));
  expect(context.warn).toHaveBeenCalledWith('Some sandbox revocations remain unconfirmed.', { sandboxRevoked: 1, sandboxHeld: 1 });
});

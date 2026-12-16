/** @jest-environment node */
import { createJobConsumer, type JobHandler } from './job-consumer';

function fixture(handler: JobHandler) {
  const message = { version: 1, jobId: '00000000-0000-4000-8000-000000000001' };
  const job = {
    id: message.jobId,
    product: 'studio',
    transitionTimeMs: Date.now(),
    operation: 'render-v1',
    state: { status: 'leased', attempts: 1, token: 'lease-a', expiresAt: Date.now() + 60_000 },
  };
  const claim = jest.fn().mockResolvedValueOnce(job).mockResolvedValue(null);
  const settle = jest.fn().mockResolvedValue({ state: { status: 'completed' } });
  const repository = { claim, settle };
  return {
    job,
    message,
    claim,
    settle,
    consume: createJobConsumer(repository, new Map([['studio:render-v1', handler]])),
  };
}

it('processes a lookup message once and settles using the current lease token', async () => {
  const handler = jest.fn().mockResolvedValue('completed');
  const { consume, job, message, settle } = fixture(handler);
  const signal = new AbortController().signal;
  await expect(consume(btoa(JSON.stringify(message)), signal)).resolves.toBe('completed');
  await expect(consume(message, signal)).resolves.toBe('already-handled');
  expect(handler).toHaveBeenCalledTimes(1);
  expect(handler).toHaveBeenCalledWith(job, expect.any(AbortSignal), new Map());
  expect(settle).toHaveBeenCalledWith(job.id, 'lease-a', 'completed');
});

it('ignores malformed messages and keeps an uncertain handler failure for reconciliation', async () => {
  const { consume, job, claim, settle } = fixture(async () => {
    throw new Error('Uncertain');
  });
  const signal = new AbortController().signal;
  await expect(consume('invalid', signal)).resolves.toBe('invalid-message');
  await expect(consume({ version: 1, jobId: job.id, product: 'studio' }, signal)).resolves.toBe('invalid-message');
  expect(claim).not.toHaveBeenCalled();
  settle.mockResolvedValueOnce({ state: { status: 'reconcile' } });
  await expect(consume({ version: 1, jobId: job.id }, signal)).resolves.toBe('reconcile');
  expect(settle).toHaveBeenCalledWith(job.id, 'lease-a', 'unknown');
});

it('rejects failed settlement so the trigger can redeliver', async () => {
  const { consume, message, settle } = fixture(async () => 'completed');
  settle.mockRejectedValueOnce(new Error('Database unavailable'));
  await expect(consume(message, new AbortController().signal)).rejects.toThrow('Database unavailable');
});

it('does not dispatch or release a previously held GPU reservation', async () => {
  const execute = jest.fn().mockResolvedValue('completed');
  const { job, message, claim, settle } = fixture(execute);
  const reserveGpu = jest.fn().mockResolvedValue('already-held');
  settle.mockResolvedValueOnce({ state: { status: 'reconcile' } });
  const consume = createJobConsumer(
    { claim, settle, reserveGpu },
    new Map([['studio:render-v1', { accelerator: 'a100', execute }]]),
  );
  await expect(consume(message, new AbortController().signal)).resolves.toBe('reconcile');
  expect(reserveGpu).toHaveBeenCalledWith(job.id, job.state.token, 'a100');
  expect(execute).not.toHaveBeenCalled();
  expect(settle).toHaveBeenCalledWith(job.id, 'lease-a', 'unknown');
});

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

it('requires a paid reservation and settles measured credits before completing the job', async () => {
  const { job, message, claim, settle } = fixture(jest.fn());
  const hold = { settle: jest.fn().mockResolvedValue(undefined), release: jest.fn(), reconcile: jest.fn() };
  const reserve = jest.fn().mockResolvedValue(hold);
  const execute = jest.fn().mockResolvedValue({ status: 'completed', actualCredits: 5n });
  const consume = createJobConsumer({ claim, settle }, new Map([['studio:render-v1', { reserve, execute }]]));
  await expect(consume(message, new AbortController().signal)).resolves.toBe('completed');
  expect(reserve).toHaveBeenCalledWith(job, new Map(), expect.any(AbortSignal));
  expect(reserve.mock.invocationCallOrder[0]).toBeLessThan(execute.mock.invocationCallOrder[0]);
  expect(hold.settle).toHaveBeenCalledWith({ status: 'completed', actualCredits: 5n });
  expect(hold.settle.mock.invocationCallOrder[0]).toBeLessThan(settle.mock.invocationCallOrder[0]);
  expect(hold.reconcile).not.toHaveBeenCalled();
});

it('finalizes a known paid outcome after the worker lease expires', async () => {
  const { job, message, claim, settle } = fixture(jest.fn());
  settle.mockResolvedValueOnce(null);
  const finalizeReconciledJob = jest.fn().mockResolvedValue({ state: { status: 'failed' } });
  const hold = { settle: jest.fn().mockResolvedValue(undefined), release: jest.fn(), reconcile: jest.fn() };
  const execute = jest.fn().mockResolvedValue({ status: 'failed', actualCredits: 2n });
  const consume = createJobConsumer(
    { claim, settle, finalizeReconciledJob },
    new Map([['studio:render-v1', { reserve: async () => hold, execute }]]),
  );
  await expect(consume(message, new AbortController().signal)).resolves.toBe('failed');
  expect(finalizeReconciledJob).toHaveBeenCalledWith(job, job.id, job.state.token, 'failed');
  expect(hold.settle.mock.invocationCallOrder[0]).toBeLessThan(finalizeReconciledJob.mock.invocationCallOrder[0]);
});

it('does not dispatch a paid job without a hold or after cancellation during reservation', async () => {
  const execute = jest.fn();
  for (const withHold of [false, true]) {
    const { message, claim, settle } = fixture(jest.fn());
    const stop = new AbortController();
    const hold = { settle: jest.fn(), release: jest.fn().mockResolvedValue(undefined), reconcile: jest.fn() };
    const reserve = async () => {
      if (!withHold) return null;
      stop.abort();
      return hold;
    };
    const consume = createJobConsumer({ claim, settle }, new Map([['studio:render-v1', { reserve, execute }]]));
    await consume(message, stop.signal);
    expect(settle).toHaveBeenCalledWith(message.jobId, 'lease-a', 'not-dispatched');
    expect(hold.release).toHaveBeenCalledTimes(withHold ? 1 : 0);
  }
  expect(execute).not.toHaveBeenCalled();
});

it('releases a paid hold when the dispatch claim is denied before execution', async () => {
  const { message, claim, settle } = fixture(jest.fn());
  const hold = {
    beginDispatch: jest.fn().mockResolvedValue(false),
    release: jest.fn().mockResolvedValue(undefined),
    settle: jest.fn(),
    reconcile: jest.fn(),
  };
  const execute = jest.fn();
  const consume = createJobConsumer({ claim, settle }, new Map([['studio:render-v1', {
    reserve: async () => hold,
    execute,
  }]]));
  await consume(message, new AbortController().signal);
  expect(execute).not.toHaveBeenCalled();
  expect(hold.release).toHaveBeenCalledTimes(1);
  expect(settle).toHaveBeenCalledWith(message.jobId, 'lease-a', 'not-dispatched');
});

it('retains the commercial hold and GPU slot when accounting cannot settle', async () => {
  const { message, claim, settle } = fixture(jest.fn());
  const reserveGpu = jest.fn().mockResolvedValue('reserved');
  const hold = {
    settle: jest.fn().mockRejectedValue(new Error('Accounting unavailable')),
    release: jest.fn(),
    reconcile: jest.fn().mockResolvedValue(undefined),
  };
  const consume = createJobConsumer(
    { claim, settle, reserveGpu },
    new Map([
      [
        'studio:render-v1',
        {
          accelerator: 'a100' as const,
          reserve: async () => hold,
          execute: async () => ({ status: 'completed' as const, actualCredits: 5n }),
        },
      ],
    ]),
  );
  await consume(message, new AbortController().signal);
  expect(hold.reconcile).toHaveBeenCalledWith({ status: 'completed', actualCredits: 5n });
  expect(hold.release).not.toHaveBeenCalled();
  expect(settle).toHaveBeenCalledWith(message.jobId, 'lease-a', 'unknown');
});

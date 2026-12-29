import { createStudioCpuRenderWorker } from './studio-cpu-render-worker';

const job = {
  id: '88888888-8888-4888-8888-888888888888',
  tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  product: 'studio',
  operation: 'studio-cpu-render-v1',
  idempotencyKey: 'render-op-0001',
  requestSha256: 'c'.repeat(64),
  state: { token: 'lease-1' },
} as Parameters<Extract<ReturnType<typeof createStudioCpuRenderWorker>, (...args: never[]) => unknown>>[0];
const source = {
  artifactId: '44444444-4444-4444-8444-444444444444',
  revisionId: '55555555-5555-4555-8555-555555555555',
  rightsDecisionId: '66666666-6666-4666-8666-666666666666',
  sha256: 'a'.repeat(64),
  durationMs: 2000,
};
const request = { operation: 'trim', source, startMs: 0, endMs: 1000 };
const artifact = {
  revision: {
    product: 'studio',
    tenantId: job.tenantId,
    projectId: job.projectId,
    artifactId: source.artifactId,
    revisionId: source.revisionId,
  },
  storage: 'azure-blob',
  sha256: source.sha256,
  byteLength: 128,
  contentType: 'video/mp4',
};
const signal = new AbortController().signal;

describe('createStudioCpuRenderWorker', () => {
  test('stores a pinned render privately and completes only after output authorization rechecks', async () => {
    const execute = jest.fn().mockResolvedValue({
      bytes: new Uint8Array([1, 2, 3]),
      sha256: 'b'.repeat(64),
      contentType: 'video/mp4',
      durationMs: 1000,
      version: 'cpu-processing-v1',
      compute: 'cpu',
    });
    const authorizeOutput = jest.fn().mockResolvedValue(undefined);
    const storeOutput = jest.fn().mockResolvedValue('77777777-7777-4777-8777-777777777777');
    const persistOutput = jest.fn().mockResolvedValue(undefined);
    const worker = createStudioCpuRenderWorker({
      enabled: () => true,
      load: jest.fn().mockResolvedValue({ contractId: '33333333-3333-4333-8333-333333333333', requestSha256: job.requestSha256, planSha256: 'd'.repeat(64), request }),
      currentLease: jest.fn().mockResolvedValue(true),
      authorizeOutput,
      authorizeSource: jest.fn().mockResolvedValue(undefined),
      worker: { ffmpeg: '/usr/bin/ffmpeg', ffprobe: '/usr/bin/ffprobe', readSource: jest.fn() },
      storeOutput,
      persistOutput,
      execute: execute as never,
    });
    if (typeof worker !== 'function') throw new Error('Expected CPU handler.');

    await expect(worker(job, signal, new Map([['source', artifact as never]]))).resolves.toBe('completed');
    expect(authorizeOutput).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledWith(request, expect.objectContaining({ signal }));
    expect(storeOutput).toHaveBeenCalledWith(expect.objectContaining({
      scope: expect.objectContaining({
        tenantId: job.tenantId,
        projectId: job.projectId,
        contractId: '33333333-3333-4333-8333-333333333333',
        operationKey: 'studio-render-' + job.id,
      }),
      output: expect.objectContaining({ mimeType: 'video/mp4' }),
    }));
    expect(persistOutput).toHaveBeenCalledWith(expect.objectContaining({
      jobId: job.id, leaseToken: job.state.token, requestSha256: job.requestSha256,
      planSha256: 'd'.repeat(64), result: expect.objectContaining({ artifactId: '77777777-7777-4777-8777-777777777777' }),
    }));
  });

  test('does not run when disabled or the pinned input does not match', async () => {
    const execute = jest.fn();
    const base = {
      load: jest.fn().mockResolvedValue({ contractId: '33333333-3333-4333-8333-333333333333', requestSha256: job.requestSha256, planSha256: 'd'.repeat(64), request }),
      currentLease: jest.fn().mockResolvedValue(true),
      authorizeOutput: jest.fn(),
      authorizeSource: jest.fn(),
      worker: { ffmpeg: '/usr/bin/ffmpeg', ffprobe: '/usr/bin/ffprobe', readSource: jest.fn() },
      storeOutput: jest.fn(),
      persistOutput: jest.fn(),
      execute: execute as never,
    };
    const disabled = createStudioCpuRenderWorker({ ...base, enabled: () => false });
    if (typeof disabled !== 'function') throw new Error('Expected CPU handler.');
    await expect(disabled(job, signal, new Map([['source', artifact as never]]))).resolves.toBe('not-dispatched');
    const enabled = createStudioCpuRenderWorker({ ...base, enabled: () => true });
    if (typeof enabled !== 'function') throw new Error('Expected CPU handler.');
    await expect(enabled(job, signal, new Map())).resolves.toBe('not-dispatched');
    expect(execute).not.toHaveBeenCalled();
  });

  test('keeps a stored artifact unresolved when durable result linkage fails', async () => {
    const worker = createStudioCpuRenderWorker({
      enabled: () => true,
      load: jest.fn().mockResolvedValue({
        contractId: '33333333-3333-4333-8333-333333333333',
        requestSha256: job.requestSha256,
        planSha256: 'd'.repeat(64),
        request,
      }),
      currentLease: jest.fn().mockResolvedValue(true),
      authorizeOutput: jest.fn().mockResolvedValue(undefined),
      authorizeSource: jest.fn().mockResolvedValue(undefined),
      worker: { ffmpeg: '/usr/bin/ffmpeg', ffprobe: '/usr/bin/ffprobe', readSource: jest.fn() },
      storeOutput: jest.fn().mockResolvedValue('77777777-7777-4777-8777-777777777777'),
      persistOutput: jest.fn().mockRejectedValue(new Error('result write unavailable')),
      execute: jest.fn().mockResolvedValue({
        bytes: new Uint8Array([1, 2, 3]), sha256: 'b'.repeat(64), contentType: 'video/mp4',
        durationMs: 1000, version: 'cpu-processing-v1', compute: 'cpu',
      }),
    });
    if (typeof worker !== 'function') throw new Error('Expected CPU handler.');
    await expect(worker(job, signal, new Map([['source', artifact as never]]))).resolves.toBe('unknown');
  });

  test('keeps an ambiguous private artifact write unresolved for reconciliation', async () => {
    const worker = createStudioCpuRenderWorker({
      enabled: () => true,
      load: jest.fn().mockResolvedValue({
        contractId: '33333333-3333-4333-8333-333333333333',
        requestSha256: job.requestSha256,
        planSha256: 'd'.repeat(64),
        request,
      }),
      currentLease: jest.fn().mockResolvedValue(true),
      authorizeOutput: jest.fn().mockResolvedValue(undefined),
      authorizeSource: jest.fn().mockResolvedValue(undefined),
      worker: { ffmpeg: '/usr/bin/ffmpeg', ffprobe: '/usr/bin/ffprobe', readSource: jest.fn() },
      storeOutput: jest.fn().mockRejectedValue(new Error('write acknowledgement unavailable')),
      persistOutput: jest.fn(),
      execute: jest.fn().mockResolvedValue({
        bytes: new Uint8Array([1, 2, 3]), sha256: 'b'.repeat(64), contentType: 'video/mp4',
        durationMs: 1000, version: 'cpu-processing-v1', compute: 'cpu',
      }),
    });
    if (typeof worker !== 'function') throw new Error('Expected CPU handler.');
    await expect(worker(job, signal, new Map([['source', artifact as never]]))).resolves.toBe('unknown');
  });

  test('keeps an aborted in-flight render unresolved for lease reconciliation', async () => {
    const controller = new AbortController();
    const execute = jest.fn().mockImplementation(async (_request, options) => {
      controller.abort();
      options.signal.throwIfAborted();
    });
    const worker = createStudioCpuRenderWorker({
      enabled: () => true,
      load: jest.fn().mockResolvedValue({ contractId: '33333333-3333-4333-8333-333333333333', requestSha256: job.requestSha256, planSha256: 'd'.repeat(64), request }),
      currentLease: jest.fn().mockResolvedValue(true),
      authorizeOutput: jest.fn().mockResolvedValue(undefined),
      authorizeSource: jest.fn().mockResolvedValue(undefined),
      worker: { ffmpeg: '/usr/bin/ffmpeg', ffprobe: '/usr/bin/ffprobe', readSource: jest.fn() },
      storeOutput: jest.fn(),
      persistOutput: jest.fn(),
      execute: execute as never,
    });
    if (typeof worker !== 'function') throw new Error('Expected CPU handler.');
    await expect(worker(job, controller.signal, new Map([['source', artifact as never]]))).resolves.toBe('unknown');
  });
});

import { createStudioCpuProbeWorker } from './studio-cpu-probe-worker';

const job = {
  id: '88888888-8888-4888-8888-888888888888',
  tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  product: 'studio',
  operation: 'studio-cpu-probe-v1',
  requestSha256: 'a'.repeat(64),
  state: { token: '99999999-9999-4999-8999-999999999999' },
} as unknown as Parameters<Extract<ReturnType<typeof createStudioCpuProbeWorker>, (...args: never[]) => unknown>>[0];
const source = {
  artifactId: '44444444-4444-4444-8444-444444444444',
  revisionId: '55555555-5555-4555-8555-555555555555',
  rightsDecisionId: '66666666-6666-4666-8666-666666666666',
  termsSha256: 'b'.repeat(64),
  sha256: '9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a',
  byteLength: 4,
  contentType: 'video/mp4' as const,
};
const artifact = {
  revision: {
    product: 'studio',
    tenantId: job.tenantId,
    projectId: job.projectId,
    artifactId: source.artifactId,
    revisionId: source.revisionId,
  },
  sha256: source.sha256,
  byteLength: source.byteLength,
  contentType: source.contentType,
};
const signal = new AbortController().signal;

describe('createStudioCpuProbeWorker', () => {
  test('probes pinned private bytes in the worker and persists server-derived metadata after rechecks', async () => {
    const probe = jest.fn().mockResolvedValue({ durationMs: 1234, preset: 'standard-video', version: 'cpu-probe-v1' });
    const authorizeSource = jest.fn().mockResolvedValue(undefined);
    const persist = jest.fn().mockResolvedValue(undefined);
    const worker = createStudioCpuProbeWorker({
      enabled: () => true,
      load: jest.fn().mockResolvedValue({ contractId: '33333333-3333-4333-8333-333333333333', requestSha256: job.requestSha256, planSha256: 'c'.repeat(64), source }),
      currentLease: jest.fn().mockResolvedValue(true),
      authorizeSource,
      readSource: jest.fn().mockResolvedValue(new Uint8Array([1, 2, 3, 4])),
      ffprobe: '/usr/bin/ffprobe',
      persist,
      probe,
    });
    if (typeof worker !== 'function') throw new Error('Expected CPU probe handler.');

    await expect(worker(job, signal, new Map([['source', artifact as never]]))).resolves.toBe('completed');
    expect(probe).toHaveBeenCalledWith(new Uint8Array([1, 2, 3, 4]), {
      ffprobe: '/usr/bin/ffprobe',
      contentType: 'video/mp4',
      signal,
    });
    expect(authorizeSource).toHaveBeenCalledTimes(2);
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({
      jobId: job.id,
      requestSha256: job.requestSha256,
      scope: expect.objectContaining({
        product: 'studio', tenantId: job.tenantId, projectId: job.projectId,
        contractId: '33333333-3333-4333-8333-333333333333',
        artifactId: source.artifactId, revisionId: source.revisionId,
        rightsDecisionId: source.rightsDecisionId, sourceSha256: source.sha256,
        operationKey: 'studio-probe-' + job.id,
      }),
      inspection: { durationMs: 1234, preset: 'standard-video', version: 'cpu-probe-v1' },
    }));
  });

  test('does not probe when lease, digest, or pinned input is stale', async () => {
    const probe = jest.fn();
    const base = {
      enabled: () => true,
      load: jest.fn().mockResolvedValue({ contractId: '33333333-3333-4333-8333-333333333333', requestSha256: job.requestSha256, planSha256: 'c'.repeat(64), source }),
      currentLease: jest.fn().mockResolvedValue(true),
      authorizeSource: jest.fn().mockResolvedValue(undefined),
      readSource: jest.fn().mockResolvedValue(new Uint8Array([1, 2, 3, 4])),
      ffprobe: '/usr/bin/ffprobe',
      persist: jest.fn(),
      probe,
    };
    const disabled = createStudioCpuProbeWorker({ ...base, enabled: () => false });
    if (typeof disabled !== 'function') throw new Error('Expected CPU probe handler.');
    await expect(disabled(job, signal, new Map([['source', artifact as never]]))).resolves.toBe('not-dispatched');
    const mismatch = createStudioCpuProbeWorker({ ...base, enabled: () => true, currentLease: jest.fn().mockResolvedValue(false) });
    if (typeof mismatch !== 'function') throw new Error('Expected CPU probe handler.');
    await expect(mismatch(job, signal, new Map([['source', artifact as never]]))).resolves.toBe('not-dispatched');
    expect(probe).not.toHaveBeenCalled();
  });

  test.each([24_000_001, 5_000_000_000])('does not spool a %i-byte seekable source after lease loss', async (byteLength) => {
    const env = jest.replaceProperty(process, 'env', {
      ...process.env, MKETY_STUDIO_LARGE_ANALYSIS_ENABLED: 'true', MKETY_STUDIO_SEEKABLE_PROBE_ENABLED: 'true',
      MKETY_STUDIO_MANAGED_INDEXER_SOURCE_ENABLED: 'true',
    });
    try {
      const largeSource = { ...source, byteLength };
      const openLargeSource = jest.fn();
      const currentLease = jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
      const persist = jest.fn();
      const worker = createStudioCpuProbeWorker({
        enabled: () => true,
        load: jest.fn().mockResolvedValue({ contractId: '33333333-3333-4333-8333-333333333333', requestSha256: job.requestSha256, planSha256: 'c'.repeat(64), source: largeSource }),
        currentLease,
        authorizeSource: jest.fn().mockResolvedValue(undefined),
        readSource: jest.fn(),
        openLargeSource,
        async openSeekableSource({ authorizeCurrentLeaseAndSource, signal }) {
          await authorizeCurrentLeaseAndSource(signal);
          throw new Error('Unexpected source authority.');
        },
        ffprobe: '/usr/bin/ffprobe',
        persist,
      });
      if (typeof worker !== 'function') throw new Error('Expected CPU probe handler.');
      await expect(worker(job, signal, new Map([['source', { ...artifact, byteLength: largeSource.byteLength } as never]])))
        .resolves.toBe('not-dispatched');
      expect(currentLease).toHaveBeenCalledTimes(2);
      expect(openLargeSource).not.toHaveBeenCalled();
      expect(persist).not.toHaveBeenCalled();
    } finally { env.restore(); }
  });

  test('does not persist a probe result after the worker lease expires', async () => {
    const currentLease = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const persist = jest.fn();
    const worker = createStudioCpuProbeWorker({
      enabled: () => true,
      load: jest.fn().mockResolvedValue({ contractId: '33333333-3333-4333-8333-333333333333', requestSha256: job.requestSha256, planSha256: 'c'.repeat(64), source }),
      currentLease,
      authorizeSource: jest.fn().mockResolvedValue(undefined),
      readSource: jest.fn().mockResolvedValue(new Uint8Array([1, 2, 3, 4])),
      ffprobe: '/usr/bin/ffprobe',
      persist,
      probe: jest.fn().mockResolvedValue({ durationMs: 1234, preset: 'standard-video', version: 'cpu-probe-v1' }),
    });
    if (typeof worker !== 'function') throw new Error('Expected CPU probe handler.');
    await expect(worker(job, signal, new Map([['source', artifact as never]]))).resolves.toBe('unknown');
    expect(persist).not.toHaveBeenCalled();
  });
});

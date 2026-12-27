import { createStudioVideoAnalysisSourceResolver } from './studio-video-analysis-source';

const input = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  contractId: '33333333-3333-4333-8333-333333333333',
  artifactId: '44444444-4444-4444-8444-444444444444',
};
const source = {
  artifactId: input.artifactId,
  revisionId: '55555555-5555-4555-8555-555555555555',
  rightsDecisionId: '66666666-6666-4666-8666-666666666666',
  termsSha256: 'b'.repeat(64),
  sha256: 'a'.repeat(64),
  byteLength: 128,
  contentType: 'video/mp4' as const,
};

describe('createStudioVideoAnalysisSourceResolver', () => {
  test('derives the index scope from approved rights and completed isolated probe data', async () => {
    const authorize = jest.fn().mockResolvedValue(undefined);
    const resolveApprovedSource = jest.fn().mockResolvedValue(source);
    const ensureCpuProbe = jest.fn().mockResolvedValue({ jobId: '88888888-8888-4888-8888-888888888888' });
    const readCpuProbeResult = jest.fn().mockResolvedValue({
      state: 'completed', contractId: input.contractId, tenantId: input.tenantId, projectId: input.projectId,
      planSha256: 'c'.repeat(64), source,
      inspection: { durationMs: 1234, preset: 'standard-video', version: 'cpu-probe-v1' },
      completedAt: new Date('2026-12-22T12:00:00Z'),
    });
    const resolve = createStudioVideoAnalysisSourceResolver({
      authorize, resolveApprovedSource, ensureCpuProbe, readCpuProbeResult, version: 'video-index-v1',
    });
    const signal = new AbortController().signal;

    await expect(resolve(input, signal)).resolves.toEqual({
      product: 'studio', ...input,
      revisionId: source.revisionId, rightsDecisionId: source.rightsDecisionId,
      sourceSha256: source.sha256, sourceDurationMs: 1234,
      preset: 'standard-video', version: 'video-index-v1',
    });
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(ensureCpuProbe).toHaveBeenCalledWith(source, signal);
  });

  test.each(['pending', 'failed'] as const)('preserves the durable %s probe state', async (state) => {
    const resolve = createStudioVideoAnalysisSourceResolver({
      authorize: jest.fn().mockResolvedValue(undefined),
      resolveApprovedSource: jest.fn().mockResolvedValue(source),
      ensureCpuProbe: jest.fn().mockResolvedValue({ jobId: '88888888-8888-4888-8888-888888888888' }),
      readCpuProbeResult: jest.fn().mockResolvedValue({ state }),
      version: 'video-index-v1',
    });
    await expect(resolve(input, new AbortController().signal)).resolves.toEqual({
      state, jobId: '88888888-8888-4888-8888-888888888888',
    });
  });

  test.each([
    [96_000_001, 'video/mp4', true, true, true],
    [30_000_000_000, 'video/mp4', true, true, true],
    [30_000_000_001, 'video/mp4', true, true, false],
    [96_000_001, 'audio/wav', true, true, false],
    [96_000_001, 'video/mp4', false, true, false],
    [96_000_001, 'video/mp4', true, false, false],
    [96_000_000, 'video/mp4', false, false, true],
  ] as const)('handles %i bytes of %s (seekable: %s, proof reader: %s)', async (
    byteLength, contentType, seekable, hasReader, admitted,
  ) => {
    const env = jest.replaceProperty(process, 'env', {
      ...process.env, MKETY_STUDIO_LARGE_ANALYSIS_ENABLED: 'true',
      MKETY_STUDIO_SEEKABLE_PROBE_ENABLED: String(seekable), MKETY_STUDIO_MANAGED_INDEXER_SOURCE_ENABLED: 'true',
    });
    try {
      const approved = { ...source, byteLength, contentType };
      const requireManagedSource = jest.fn().mockResolvedValue(undefined);
      const ensureCpuProbe = jest.fn().mockResolvedValue({ jobId: '88888888-8888-4888-8888-888888888888' });
      const resolve = createStudioVideoAnalysisSourceResolver({
        authorize: jest.fn().mockResolvedValue(undefined),
        resolveApprovedSource: jest.fn().mockResolvedValue(approved),
        requireManagedSource: hasReader ? requireManagedSource : undefined,
        ensureCpuProbe,
        readCpuProbeResult: jest.fn().mockResolvedValue({ state: 'pending' }),
        version: 'video-index-v1',
      });
      const signal = new AbortController().signal;
      if (admitted) {
        await expect(resolve(input, signal)).resolves.toMatchObject({ state: 'pending' });
        expect(ensureCpuProbe).toHaveBeenCalledWith(approved, signal);
      } else {
        await expect(resolve(input, signal)).rejects.toThrow();
        expect(ensureCpuProbe).not.toHaveBeenCalled();
      }
      if (admitted && hasReader) expect(requireManagedSource).toHaveBeenCalledWith(input, approved, signal);
      else expect(requireManagedSource).not.toHaveBeenCalled();
    } finally { env.restore(); }
  });

  test('does not enqueue a large probe when the required source proof is rejected', async () => {
    const env = jest.replaceProperty(process, 'env', {
      ...process.env, MKETY_STUDIO_LARGE_ANALYSIS_ENABLED: 'true',
      MKETY_STUDIO_SEEKABLE_PROBE_ENABLED: 'true', MKETY_STUDIO_MANAGED_INDEXER_SOURCE_ENABLED: 'true',
    });
    try {
      const ensureCpuProbe = jest.fn();
      const resolve = createStudioVideoAnalysisSourceResolver({
        authorize: jest.fn().mockResolvedValue(undefined),
        resolveApprovedSource: jest.fn().mockResolvedValue({ ...source, byteLength: 5_000_000_000 }),
        requireManagedSource: jest.fn().mockRejectedValue(new Error('Managed Studio analysis unavailable.')),
        ensureCpuProbe,
        readCpuProbeResult: jest.fn(),
        version: 'video-index-v1',
      });
      await expect(resolve(input, new AbortController().signal)).rejects.toThrow('Managed Studio analysis unavailable.');
      expect(ensureCpuProbe).not.toHaveBeenCalled();
    } finally { env.restore(); }
  });

  test.each(['pending', 'failed'] as const)('returns managed preparation %s without enqueueing a probe', async (state) => {
    const env = jest.replaceProperty(process, 'env', {
      ...process.env, MKETY_STUDIO_LARGE_ANALYSIS_ENABLED: 'true',
      MKETY_STUDIO_SEEKABLE_PROBE_ENABLED: 'true', MKETY_STUDIO_MANAGED_INDEXER_SOURCE_ENABLED: 'true',
    });
    try {
      const ensureCpuProbe = jest.fn();
      const readCpuProbeResult = jest.fn();
      const resolve = createStudioVideoAnalysisSourceResolver({
        authorize: jest.fn().mockResolvedValue(undefined),
        resolveApprovedSource: jest.fn().mockResolvedValue({ ...source, byteLength: 5_000_000_000 }),
        requireManagedSource: jest.fn().mockResolvedValue(state),
        ensureCpuProbe, readCpuProbeResult, version: 'video-index-v1',
      });
      await expect(resolve(input, new AbortController().signal)).resolves.toEqual({ state });
      expect(ensureCpuProbe).not.toHaveBeenCalled();
      expect(readCpuProbeResult).not.toHaveBeenCalled();
    } finally { env.restore(); }
  });

  test('rejects probe output for a different source or media preset', async () => {
    const createResolve = (probe: unknown) => createStudioVideoAnalysisSourceResolver({
      authorize: jest.fn().mockResolvedValue(undefined),
      resolveApprovedSource: jest.fn().mockResolvedValue(source),
      ensureCpuProbe: jest.fn().mockResolvedValue({ jobId: '88888888-8888-4888-8888-888888888888' }),
      readCpuProbeResult: jest.fn().mockResolvedValue(probe),
      version: 'video-index-v1',
    });
    const signal = new AbortController().signal;
    await expect(createResolve({
      state: 'completed', contractId: input.contractId, tenantId: input.tenantId, projectId: input.projectId,
      planSha256: 'c'.repeat(64), completedAt: new Date('2026-12-22T12:00:00Z'),
      source: { ...source, sha256: 'c'.repeat(64) },
      inspection: { durationMs: 1234, preset: 'standard-video', version: 'cpu-probe-v1' },
    })(input, signal)).rejects.toThrow('CPU probe result does not match the approved source.');
    await expect(createResolve({
      state: 'completed', contractId: input.contractId, tenantId: input.tenantId, projectId: input.projectId,
      planSha256: 'c'.repeat(64), completedAt: new Date('2026-12-22T12:00:00Z'), source,
      inspection: { durationMs: 1234, preset: 'standard-audio', version: 'cpu-probe-v1' },
    })(input, signal)).rejects.toThrow('CPU probe preset mismatch.');
  });

  test.each(['pending', 'failed'] as const)('does not reveal %s after rights change', async (state) => {
    const resolve = createStudioVideoAnalysisSourceResolver({
      authorize: jest.fn().mockResolvedValue(undefined),
      resolveApprovedSource: jest.fn().mockResolvedValueOnce(source).mockResolvedValueOnce(null),
      ensureCpuProbe: jest.fn().mockResolvedValue({ jobId: '88888888-8888-4888-8888-888888888888' }),
      readCpuProbeResult: jest.fn().mockResolvedValue({ state }),
      version: 'video-index-v1',
    });
    await expect(resolve(input, new AbortController().signal)).rejects.toThrow();
  });

  test('rejects a changed source revision even with a completed probe', async () => {
    const resolve = createStudioVideoAnalysisSourceResolver({
      authorize: jest.fn().mockResolvedValue(undefined),
      resolveApprovedSource: jest.fn().mockResolvedValueOnce(source)
        .mockResolvedValueOnce({ ...source, sha256: 'd'.repeat(64) }),
      ensureCpuProbe: jest.fn().mockResolvedValue({ jobId: '88888888-8888-4888-8888-888888888888' }),
      readCpuProbeResult: jest.fn().mockResolvedValue({
        state: 'completed', contractId: input.contractId, tenantId: input.tenantId, projectId: input.projectId,
        planSha256: 'c'.repeat(64), source,
        inspection: { durationMs: 1234, preset: 'standard-video', version: 'cpu-probe-v1' },
        completedAt: new Date('2026-12-22T12:00:00Z'),
      }),
      version: 'video-index-v1',
    });
    await expect(resolve(input, new AbortController().signal)).rejects.toThrow('Approved video source changed.');
  });
});

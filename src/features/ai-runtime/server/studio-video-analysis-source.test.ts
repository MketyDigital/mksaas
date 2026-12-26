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

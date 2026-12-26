import { prepareStudioCpuProbePlan, readStudioCpuProbeResult } from './studio-cpu-probe-plan-store';

const raw = {
  contractId: '33333333-3333-4333-8333-333333333333',
  tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  source: {
    artifactId: '44444444-4444-4444-8444-444444444444',
    revisionId: '55555555-5555-4555-8555-555555555555',
    rightsDecisionId: '66666666-6666-4666-8666-666666666666',
    termsSha256: 'b'.repeat(64),
    sha256: 'a'.repeat(64),
    byteLength: 128,
    contentType: 'video/mp4',
  },
};

describe('prepareStudioCpuProbePlan', () => {
  test('binds a durable job request to the exact rights-reviewed immutable source', async () => {
    const first = await prepareStudioCpuProbePlan(raw);
    const duplicate = await prepareStudioCpuProbePlan(raw);
    expect(first.admission).toEqual(duplicate.admission);
    expect(first.admission.operation).toBe('studio-cpu-probe-v1');
    expect(first.inputs.artifacts).toEqual([{
      role: 'source', artifactId: raw.source.artifactId, revisionId: raw.source.revisionId, sha256: raw.source.sha256,
    }]);
    expect(first.planSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  test('rejects malformed or out-of-bound source plan data', async () => {
    await expect(prepareStudioCpuProbePlan({ ...raw, source: { ...raw.source, byteLength: 0 } })).rejects.toThrow();
    await expect(prepareStudioCpuProbePlan({ ...raw, source: { ...raw.source, contentType: 'text/plain' } })).rejects.toThrow();
    await expect(prepareStudioCpuProbePlan({ ...raw, projectId: 'bad' })).rejects.toThrow();
  });
});


describe('readStudioCpuProbeResult', () => {
  async function databaseFor(status: string, result: unknown = null, completedAt: Date | null = null) {
    const prepared = await prepareStudioCpuProbePlan(raw);
    const row = {
      stored: {
        contractId: raw.contractId,
        planSha256: prepared.planSha256,
        plan: raw,
        result,
        completedAt,
      },
      job: {
        id: '88888888-8888-4888-8888-888888888888',
        tenantId: raw.tenantId,
        projectId: raw.projectId,
        product: 'studio',
        operation: 'studio-cpu-probe-v1',
        idempotencyKey: prepared.admission.idempotencyKey,
        requestSha256: prepared.requestSha256,
        state: { status, attempts: 1 },
      },
    };
    const query = {
      from: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockResolvedValue([row]),
    };
    return { database: { select: jest.fn().mockReturnValue(query) } as never, row };
  }

  test('returns only a persisted result tied to a completed, matching job', async () => {
    const inspection = { durationMs: 1234, preset: 'standard-video', version: 'cpu-probe-v1' };
    const { database } = await databaseFor('completed', inspection, new Date('2026-12-22T12:00:00Z'));
    await expect(readStudioCpuProbeResult(database, {
      jobId: '88888888-8888-4888-8888-888888888888',
      tenantId: raw.tenantId,
      projectId: raw.projectId,
      contractId: raw.contractId,
    })).resolves.toEqual(expect.objectContaining({
      contractId: raw.contractId,
      tenantId: raw.tenantId,
      projectId: raw.projectId,
      state: 'completed',
      source: raw.source,
      inspection,
      completedAt: new Date('2026-12-22T12:00:00Z'),
    }));
  });

  test('returns pending for work that has not completed', async () => {
    const { database } = await databaseFor('queued');
    await expect(readStudioCpuProbeResult(database, {
      jobId: '88888888-8888-4888-8888-888888888888',
      tenantId: raw.tenantId,
      projectId: raw.projectId,
      contractId: raw.contractId,
    })).resolves.toEqual({ state: 'pending' });

    const failed = await databaseFor('failed');
    await expect(readStudioCpuProbeResult(failed.database, {
      jobId: '88888888-8888-4888-8888-888888888888',
      tenantId: raw.tenantId,
      projectId: raw.projectId,
      contractId: raw.contractId,
    })).resolves.toEqual({ state: 'failed' });
  });

  test.each(['queued', 'failed', 'completed'])('denies another agreement even if a %s row is returned', async (status) => {
    const { database } = await databaseFor(status);
    await expect(readStudioCpuProbeResult(database, {
      jobId: '88888888-8888-4888-8888-888888888888',
      tenantId: raw.tenantId,
      projectId: raw.projectId,
      contractId: '99999999-9999-4999-8999-999999999999',
    })).resolves.toBeNull();
  });

  test('rejects completed rows with missing result or plan integrity mismatch', async () => {
    const missing = await databaseFor('completed');
    await expect(readStudioCpuProbeResult(missing.database, {
      jobId: '88888888-8888-4888-8888-888888888888',
      tenantId: raw.tenantId,
      projectId: raw.projectId,
      contractId: raw.contractId,
    })).rejects.toThrow('Completed CPU probe result is unavailable.');

    missing.row.stored.planSha256 = 'f'.repeat(64);
    await expect(readStudioCpuProbeResult(missing.database, {
      jobId: '88888888-8888-4888-8888-888888888888',
      tenantId: raw.tenantId,
      projectId: raw.projectId,
      contractId: raw.contractId,
    })).rejects.toThrow('CPU probe result integrity mismatch.');
  });
});

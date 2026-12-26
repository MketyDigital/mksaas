import { prepareStudioCpuRenderPlan, readStudioCpuRenderResult } from './studio-cpu-render-plan-store';

const base = {
  contractId: '33333333-3333-4333-8333-333333333333',
  tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  request: {
    operation: 'trim' as const,
    source: {
      artifactId: '44444444-4444-4444-8444-444444444444',
      revisionId: '55555555-5555-4555-8555-555555555555',
      sha256: 'a'.repeat(64),
      rightsDecisionId: '66666666-6666-4666-8666-666666666666',
      durationMs: 2000,
    },
    startMs: 250,
    endMs: 1250,
  },
};

describe('prepareStudioCpuRenderPlan', () => {
  test('binds durable inputs and idempotency to contract, rights-reviewed sources and render request', async () => {
    const first = await prepareStudioCpuRenderPlan(base);
    const duplicate = await prepareStudioCpuRenderPlan(base);
    expect(first.admission).toEqual(duplicate.admission);
    expect(first.admission.operation).toBe('studio-cpu-render-v1');
    expect(first.inputs.artifacts).toEqual([{
      role: 'source-0',
      artifactId: base.request.source.artifactId,
      revisionId: base.request.source.revisionId,
      sha256: base.request.source.sha256,
    }]);
    expect(first.planSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  test('different render parameters get distinct idempotency while preserving pinned input digest', async () => {
    const first = await prepareStudioCpuRenderPlan(base);
    const different = await prepareStudioCpuRenderPlan({
      ...base,
      request: { ...base.request, startMs: 500 },
    });
    expect(different.admission.idempotencyKey).not.toBe(first.admission.idempotencyKey);
    expect(different.planSha256).not.toBe(first.planSha256);
    expect(different.requestSha256).toBe(first.requestSha256);
  });

  test('rejects malformed contract and operation data', async () => {
    await expect(prepareStudioCpuRenderPlan({ ...base, contractId: 'bad' })).rejects.toThrow();
    await expect(prepareStudioCpuRenderPlan({
      ...base,
      request: { ...base.request, operation: 'shell', command: 'ffmpeg' },
    })).rejects.toThrow();
  });
});


describe('readStudioCpuRenderResult', () => {
  const scope = { jobId: '88888888-8888-4888-8888-888888888888', tenantId: base.tenantId,
    projectId: base.projectId, contractId: base.contractId };
  const result = { artifactId: '77777777-7777-4777-8777-777777777777', status: 'rights-review-required',
    sha256: 'b'.repeat(64), contentType: 'video/mp4', durationMs: 1000, version: 'cpu-processing-v1', compute: 'cpu' };
  const completedAt = new Date('2026-12-26T07:00:00Z');

  async function databaseFor(status: string, output: unknown = null) {
    const prepared = await prepareStudioCpuRenderPlan(base);
    const row = {
      stored: { contractId: base.contractId, planSha256: prepared.planSha256, plan: base,
        result: output, completedAt: output ? completedAt : null },
      job: { requestSha256: prepared.requestSha256, idempotencyKey: prepared.admission.idempotencyKey,
        state: { status } },
    };
    const query = { from: jest.fn().mockReturnThis(), innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockResolvedValue([row]) };
    return { database: { select: jest.fn().mockReturnValue(query) } as never, row };
  }

  test('returns a completed output only under the matching agreement', async () => {
    const { database } = await databaseFor('completed', result);
    await expect(readStudioCpuRenderResult(database, scope)).resolves.toEqual({ state: 'completed', result, completedAt });
  });

  test.each(['queued', 'failed', 'completed'])('denies another agreement even if a %s row is returned', async (status) => {
    const { database } = await databaseFor(status, status === 'completed' ? result : null);
    await expect(readStudioCpuRenderResult(database, {
      ...scope, contractId: '99999999-9999-4999-8999-999999999999',
    })).resolves.toBeNull();
  });

  test('denies an inconsistent stored contract and embedded plan', async () => {
    const { database, row } = await databaseFor('completed', result);
    row.stored.contractId = '99999999-9999-4999-8999-999999999999';
    await expect(readStudioCpuRenderResult(database, {
      ...scope, contractId: row.stored.contractId,
    })).rejects.toThrow('CPU render result integrity mismatch.');
  });

  test.each([['queued', 'pending'], ['failed', 'failed']])('preserves %s state for the matching agreement', async (status, state) => {
    const { database } = await databaseFor(status);
    await expect(readStudioCpuRenderResult(database, scope)).resolves.toEqual({ state });
  });
});

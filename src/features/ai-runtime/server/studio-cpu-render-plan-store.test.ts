import { prepareStudioCpuRenderPlan } from './studio-cpu-render-plan-store';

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

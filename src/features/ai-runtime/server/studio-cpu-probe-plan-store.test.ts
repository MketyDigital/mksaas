import { prepareStudioCpuProbePlan } from './studio-cpu-probe-plan-store';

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

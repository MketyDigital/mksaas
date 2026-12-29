/** @jest-environment node */
import { createMediaDerivationReuse, derivedResultKey, planMediaDerivation } from './media-derivation-reuse';
import type { PrivateArtifact } from './private-artifacts';

const scope = { product: 'studio' as const, tenantId: 'tenant-a', projectId: 'project-a' };
const source: PrivateArtifact = {
  revision: { ...scope, artifactId: '00000000-0000-4000-8000-000000000001', revisionId: '00000000-0000-4000-8000-000000000002' },
  storage: 'azure-blob', sha256: 'a'.repeat(64), byteLength: 100, contentType: 'video/mp4',
};
const result: PrivateArtifact = {
  ...source, revision: { ...scope, artifactId: '00000000-0000-4000-8000-000000000003', revisionId: '00000000-0000-4000-8000-000000000004' },
  sha256: 'b'.repeat(64), contentType: 'application/json',
};
const profile = { operation: 'media-index-v1' as const, provider: 'indexer', modelVersion: 'v1', pipelineVersion: 'v1',
  parametersSha256: 'c'.repeat(64), reusePolicySha256: 'd'.repeat(64) };
const signal = new AbortController().signal;
const jobId = '00000000-0000-4000-8000-000000000005';

async function fixture() {
  const plan = await planMediaDerivation(scope, source, profile);
  const job = { ...scope, ...plan.admission, id: jobId, inputs: plan.inputs, state: { status: 'completed', attempts: 1 } };
  const index = { findReady: jest.fn().mockResolvedValue(source), findReadyByRequest: jest.fn().mockResolvedValue(result) };
  const jobs = { findByRequest: jest.fn().mockResolvedValue(job) };
  const verify = jest.fn().mockResolvedValue(undefined);
  return { lookup: createMediaDerivationReuse({ index, jobs, verify }), plan, job, index, jobs, verify };
}

it('reuses the original verified result without dispatch or new reservation', async () => {
  const f = await fixture();
  await expect(f.lookup(scope, source.revision.artifactId, profile, signal)).resolves.toMatchObject({ status: 'reused', artifact: result, jobId });
  expect(f.index.findReadyByRequest).toHaveBeenCalledWith(scope, derivedResultKey(jobId), signal);
  expect(f.verify).toHaveBeenCalledWith(result, signal);
});
it('changes identity when settings, rights, model or source revision change', async () => {
  const f = await fixture();
  for (const next of [{ ...profile, modelVersion: 'v2' }, { ...profile, parametersSha256: 'e'.repeat(64) },
    { ...profile, reusePolicySha256: 'f'.repeat(64) }]) {
    expect((await planMediaDerivation(scope, source, next)).admission.idempotencyKey).not.toBe(f.plan.admission.idempotencyKey);
  }
  const changed = { ...source, sha256: 'e'.repeat(64) };
  expect((await planMediaDerivation(scope, changed, profile)).admission.idempotencyKey).not.toBe(f.plan.admission.idempotencyKey);
});
it('does not expose unsettled, failed or ambiguous results or restart work', async () => {
  const f = await fixture();
  for (const status of ['queued', 'leased', 'failed', 'reconcile']) {
    f.jobs.findByRequest.mockResolvedValueOnce({ ...f.job, state: { status, attempts: 1 } });
    await expect(f.lookup(scope, source.revision.artifactId, profile, signal)).resolves.toMatchObject({ status });
  }
  expect(f.index.findReadyByRequest).not.toHaveBeenCalled();
  f.jobs.findByRequest.mockResolvedValueOnce(null);
  await expect(f.lookup(scope, source.revision.artifactId, profile, signal)).resolves.toMatchObject({ status: 'missing' });
});
it('fails closed for missing, corrupt or cross-project results', async () => {
  const f = await fixture();
  f.index.findReadyByRequest.mockResolvedValueOnce(null);
  await expect(f.lookup(scope, source.revision.artifactId, profile, signal)).rejects.toThrow('repair');
  f.index.findReadyByRequest.mockResolvedValueOnce({ ...result, revision: { ...result.revision, projectId: 'other' } });
  await expect(f.lookup(scope, source.revision.artifactId, profile, signal)).rejects.toThrow('scope');
  f.verify.mockRejectedValueOnce(new Error('checksum mismatch'));
  await expect(f.lookup(scope, source.revision.artifactId, profile, signal)).rejects.toThrow('checksum');
});

it('checks result rights before reading or verifying its private bytes', async () => {
  const f = await fixture();
  const authorize = jest.fn().mockRejectedValue(new Error('Result rights unavailable'));
  await expect(f.lookup(scope, source.revision.artifactId, profile, signal, authorize)).rejects.toThrow('Result rights');
  expect(authorize).toHaveBeenCalledWith(result, jobId);
  expect(f.verify).not.toHaveBeenCalled();
});

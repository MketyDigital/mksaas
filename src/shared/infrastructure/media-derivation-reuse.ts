import { z } from 'zod';

import type { JobAdmission } from './job-delivery';
import { type JobInputs, jobInputsDigest } from './job-inputs';
import type { createPostgresArtifactIndex } from './postgres-artifact-index';
import type { createPostgresJobDelivery } from './postgres-job-delivery';
import { type ArtifactScope, assertArtifactGrant, type PrivateArtifact } from './private-artifacts';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const identifier = z.string().trim().min(1).max(200);
const profileSchema = z.strictObject({
  operation: z.enum(['media-index-v1', 'media-track-v1', 'media-preprocess-v1', 'media-transcribe-v1']),
  provider: identifier,
  modelVersion: identifier,
  pipelineVersion: identifier,
  parametersSha256: digest,
  reusePolicySha256: digest,
});

export type MediaDerivationProfile = z.infer<typeof profileSchema>;
type Index = Pick<ReturnType<typeof createPostgresArtifactIndex>, 'findReady' | 'findReadyByRequest'>;
type Jobs = Pick<ReturnType<typeof createPostgresJobDelivery>, 'findByRequest'>;

/** Server-owned profile: hashes cover actual parameters and current rights/retention policy.
 * Do not take hashes, entitlement or scope directly from an untrusted client.
 * Reuse is intentionally restricted to the same project and immutable source revision.
 */
export async function planMediaDerivation(scope: ArtifactScope, source: PrivateArtifact, profile: MediaDerivationProfile) {
  assertArtifactGrant(scope, source.storage, { artifact: source, expiresInSeconds: 60 });
  const normalized = profileSchema.parse(profile);
  const inputs: JobInputs = {
    version: 1,
    artifacts: [{
      role: 'source',
      artifactId: source.revision.artifactId,
      revisionId: source.revision.revisionId,
      sha256: source.sha256,
    }],
  };
  const requestSha256 = await jobInputsDigest(inputs);
  const bytes = new TextEncoder().encode(JSON.stringify({
    scope: { product: scope.product, tenantId: scope.tenantId, projectId: scope.projectId },
    requestSha256,
    profile: normalized,
  }));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const key = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const admission: JobAdmission = { scope, operation: normalized.operation, idempotencyKey: 'derive-v1-' + key, requestSha256 };
  return { admission, inputs };
}

export function derivedResultKey(jobId: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(jobId)) throw new Error('Invalid derived media job ID.');
  return 'derived-result:' + jobId;
}

/** Read-only reuse gate. Caller must reauthorize source/retention/rights and
 * authorize the operation before invoking this service. Workers must store the
 * verified result under derivedResultKey(job.id) before terminal settlement.
 * A missing or corrupt completed output is a repair case, never a new paid job.
 */
export function createMediaDerivationReuse(input: {
  index: Index;
  jobs: Jobs;
  verify(artifact: PrivateArtifact, signal: AbortSignal): Promise<void>;
}) {
  return async function lookup(scope: ArtifactScope, sourceId: string, profile: MediaDerivationProfile, signal: AbortSignal,
    authorizeResult?: (artifact: PrivateArtifact, jobId: string) => Promise<void>) {
    signal.throwIfAborted();
    const source = await input.index.findReady(scope, sourceId, signal);
    if (!source || source.revision.artifactId !== sourceId) throw new Error('Source artifact is unavailable.');
    const plan = await planMediaDerivation(scope, source, profile);
    const job = await input.jobs.findByRequest(plan.admission);
    signal.throwIfAborted();
    if (!job) return { status: 'missing' as const, plan };
    if (job.tenantId !== scope.tenantId || job.projectId !== scope.projectId || job.product !== scope.product ||
        job.operation !== plan.admission.operation || job.idempotencyKey !== plan.admission.idempotencyKey ||
        job.requestSha256 !== plan.admission.requestSha256 || !job.inputs ||
        await jobInputsDigest(job.inputs) !== plan.admission.requestSha256) {
      throw new Error('Derived media job identity mismatch.');
    }
    if (job.state.status !== 'completed') return { status: job.state.status, jobId: job.id, plan };
    const artifact = await input.index.findReadyByRequest(scope, derivedResultKey(job.id), signal);
    if (!artifact) throw new Error('Completed derived media requires repair.');
    assertArtifactGrant(scope, artifact.storage, { artifact, expiresInSeconds: 60 });
    if (authorizeResult) await authorizeResult(artifact, job.id);
    signal.throwIfAborted();
    await input.verify(artifact, signal);
    signal.throwIfAborted();
    return { status: 'reused' as const, artifact, jobId: job.id, plan };
  };
}

import type { JobHandlerRegistration } from './job-consumer';
import type { JobAdmission } from './job-delivery';
import { type JobInputs, jobInputsDigest } from './job-inputs';
import type { createPrivateArtifactContent } from './private-artifact-content';
import { assertArtifactGrant, type PrivateArtifact } from './private-artifacts';

export const artifactVerificationOperation = 'verify-private-artifact-v1';

/** Builds a bounded, replay-safe request from an already-authorized artifact. */
export async function createArtifactVerificationRequest(
  scope: JobAdmission['scope'],
  artifact: PrivateArtifact,
  idempotencyKey: string,
): Promise<JobAdmission & { inputs: JobInputs }> {
  assertArtifactGrant(scope, artifact.storage, { artifact, expiresInSeconds: 60 });
  const inputs: JobInputs = {
    version: 1,
    artifacts: [{
      role: 'source',
      artifactId: artifact.revision.artifactId,
      revisionId: artifact.revision.revisionId,
      sha256: artifact.sha256,
    }],
  };
  return { scope, operation: artifactVerificationOperation, idempotencyKey, inputs, requestSha256: await jobInputsDigest(inputs) };
}

/** Reads only the pinned revision. Unknown storage failures stay in reconciliation. */
export function createArtifactVerificationHandlers(
  content: Pick<ReturnType<typeof createPrivateArtifactContent>, 'verify'>,
): ReadonlyMap<string, JobHandlerRegistration> {
  const execute: JobHandlerRegistration = async (_job, signal, inputs) => {
    const artifact = inputs.get('source');
    if (inputs.size !== 1 || !artifact) throw new Error('Artifact verification requires exactly one source.');
    await content.verify(artifact, signal);
    return 'completed';
  };
  return new Map(['ai-workspace', 'studio', 'factsport-tv'].map(
    (product) => [`${product}:${artifactVerificationOperation}`, execute],
  ));
}

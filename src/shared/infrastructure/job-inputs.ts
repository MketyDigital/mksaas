import { z } from 'zod';

import type { PrivateArtifactIndex } from './private-artifact-content';
import type { ArtifactScope, PrivateArtifact } from './private-artifacts';

const artifactId = z.string().regex(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
const role = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);

export const jobInputsSchema = z
  .strictObject({
    version: z.literal(1),
    artifacts: z
      .array(
        z.strictObject({
          role,
          artifactId,
          revisionId: artifactId,
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
        }),
      )
      .max(32),
  })
  .refine(
    ({ artifacts }) => new Set(artifacts.map((item) => item.role)).size === artifacts.length,
    'Job input roles must be unique.',
  );

export type JobInputs = z.infer<typeof jobInputsSchema>;

export async function jobInputsDigest(inputs: JobInputs): Promise<string> {
  const canonical = JSON.stringify({
    version: inputs.version,
    artifacts: [...inputs.artifacts]
      .sort((a, b) => (a.role < b.role ? -1 : a.role > b.role ? 1 : 0))
      .map(({ role, artifactId, revisionId, sha256 }) => ({ role, artifactId, revisionId, sha256 })),
  });
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Resolve only ready artifacts pinned to the manifest in the original project. */
export async function resolveJobInputs(
  index: Pick<PrivateArtifactIndex, 'findReady'>,
  scope: ArtifactScope,
  manifest: unknown,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, PrivateArtifact>> {
  const { artifacts } = jobInputsSchema.parse(manifest);
  const resolved = new Map<string, PrivateArtifact>();
  for (const input of artifacts) {
    signal.throwIfAborted();
    const artifact = await index.findReady(scope, input.artifactId, signal);
    if (
      !artifact ||
      artifact.revision.product !== scope.product ||
      artifact.revision.tenantId !== scope.tenantId ||
      artifact.revision.projectId !== scope.projectId ||
      artifact.revision.artifactId !== input.artifactId ||
      artifact.revision.revisionId !== input.revisionId ||
      artifact.sha256 !== input.sha256
    ) {
      throw new Error('Pinned job artifact is unavailable.');
    }
    resolved.set(input.role, artifact);
  }
  signal.throwIfAborted();
  return resolved;
}

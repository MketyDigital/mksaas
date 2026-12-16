import type { PrivateArtifactIndex } from './private-artifact-content';
import {
  type ArtifactScope,
  assertArtifactGrant,
  type PrivateArtifact,
  privateArtifactKey,
  type SignedArtifactAccess,
} from './private-artifacts';

export interface PrivateArtifactReadSigner {
  readonly provider: PrivateArtifact['storage'];
  signRead(key: string, expiresInSeconds: number, signal: AbortSignal): Promise<string>;
}

/** Resolve the ready record inside the caller's authorized project before signing its exact key. */
export async function grantPrivateArtifactRead(input: {
  scope: ArtifactScope;
  artifactId: string;
  expiresInSeconds: number;
  signal: AbortSignal;
  index: Pick<PrivateArtifactIndex, 'findReady'>;
  signers: ReadonlyMap<PrivateArtifact['storage'], PrivateArtifactReadSigner>;
}): Promise<SignedArtifactAccess> {
  const { scope, artifactId, expiresInSeconds, signal } = input;
  signal.throwIfAborted();
  if (
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(artifactId) ||
    !Number.isInteger(expiresInSeconds) ||
    expiresInSeconds < 1 ||
    expiresInSeconds > 900
  ) {
    throw new Error('Invalid private artifact read request.');
  }
  const artifact = await input.index.findReady(scope, artifactId, signal);
  if (!artifact || artifact.revision.artifactId !== artifactId) throw new Error('Private artifact is unavailable.');
  assertArtifactGrant(scope, artifact.storage, { artifact, expiresInSeconds });
  const signer = input.signers.get(artifact.storage);
  if (!signer || signer.provider !== artifact.storage) throw new Error('Private artifact read signing is unavailable.');

  const expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();
  signal.throwIfAborted();
  const url = new URL(await signer.signRead(privateArtifactKey(artifact.revision), expiresInSeconds, signal));
  signal.throwIfAborted();
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('Private artifact signer returned an invalid URL.');
  }
  return { url: url.toString(), expiresAt, requiredHeaders: {} };
}

export type ArtifactProduct = 'ai-workspace' | 'studio' | 'factsport-tv';

export interface ArtifactScope {
  product: ArtifactProduct;
  tenantId: string;
  projectId: string;
}

export interface ArtifactRevision extends ArtifactScope {
  artifactId: string;
  revisionId: string;
}

export type ArtifactStorageProvider = 'azure-blob' | 'cloudflare-r2';

export interface PrivateArtifact {
  readonly revision: Readonly<ArtifactRevision>;
  readonly storage: ArtifactStorageProvider;
  readonly sha256: string;
  readonly byteLength: number;
  readonly contentType: string;
}

export interface ArtifactGrantRequest {
  artifact: PrivateArtifact;
  expiresInSeconds: number;
}

export interface SignedArtifactAccess {
  url: string;
  expiresAt: string;
  requiredHeaders: Readonly<Record<string, string>>;
}

export interface PrivateArtifactStore {
  readonly provider: ArtifactStorageProvider;
  /** Grant create-only access to a single private object. */
  grantUpload(request: ArtifactGrantRequest): Promise<SignedArtifactAccess>;
  /** Check stored bytes before recording the revision as ready. */
  verifyUpload(artifact: PrivateArtifact): Promise<void>;
  /** Issue a grant only for an authorized, verified revision. */
  grantRead(request: ArtifactGrantRequest): Promise<SignedArtifactAccess>;
}

const ID = /^[a-z0-9][a-z0-9_-]{0,127}$/;

export function privateArtifactKey(revision: ArtifactRevision): string {
  const { product, tenantId, projectId, artifactId, revisionId } = revision;
  if (
    !['ai-workspace', 'studio', 'factsport-tv'].includes(product) ||
    ![tenantId, projectId, artifactId, revisionId].every((id) => typeof id === 'string' && ID.test(id))
  ) {
    throw new Error('Invalid private artifact identity.');
  }
  return `private/v1/${product}/${tenantId}/${projectId}/${artifactId}/${revisionId}`;
}

export function assertArtifactGrant(
  scope: ArtifactScope,
  storage: ArtifactStorageProvider,
  request: ArtifactGrantRequest,
): void {
  const { artifact, expiresInSeconds } = request;
  privateArtifactKey(artifact.revision);
  if (
    artifact.revision.product !== scope.product ||
    artifact.revision.tenantId !== scope.tenantId ||
    artifact.revision.projectId !== scope.projectId ||
    artifact.storage !== storage
  ) {
    throw new Error('Private artifact scope or storage mismatch.');
  }
  if (
    !/^[a-f0-9]{64}$/.test(artifact.sha256) ||
    !Number.isSafeInteger(artifact.byteLength) ||
    artifact.byteLength < 1 ||
    !/^[\w.+-]+\/[\w.+-]+$/.test(artifact.contentType) ||
    !Number.isInteger(expiresInSeconds) ||
    expiresInSeconds < 1 ||
    expiresInSeconds > 900
  ) {
    throw new Error('Invalid private artifact grant.');
  }
}

export async function verifyArtifactBytes(
  artifact: Pick<PrivateArtifact, 'byteLength' | 'sha256'>,
  bytes: ArrayBuffer,
): Promise<void> {
  if (bytes.byteLength !== artifact.byteLength) throw new Error('Artifact size mismatch.');
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== artifact.sha256) throw new Error('Artifact checksum mismatch.');
}

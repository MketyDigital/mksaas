import {
  CLIENT_UPLOAD_KEY_PREFIX,
  createPrivateArtifactContent,
  MAX_PRIVATE_MEDIA_BYTES,
  type PrivateArtifactIndex,
  type PrivateObjectContent,
} from './private-artifact-content';
import {
  type ArtifactScope,
  assertArtifactGrant,
  type PrivateArtifact,
  privateArtifactKey,
  type SignedArtifactAccess,
} from './private-artifacts';

export interface PrivateArtifactUploadIndex extends PrivateArtifactIndex {
  findUpload(scope: ArtifactScope, artifactId: string, signal: AbortSignal): Promise<PrivateArtifact | null>;
}

export interface PrivateArtifactUploadSigner {
  readonly provider: PrivateArtifact['storage'];
  signUpload(
    key: string,
    options: Pick<PrivateArtifact, 'byteLength' | 'contentType'> & { expiresInSeconds: number },
    signal: AbortSignal,
  ): Promise<SignedArtifactAccess>;
}

const allowedTypes = new Set(['image/png', 'audio/wav', 'audio/mpeg', 'audio/flac']);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function createPrivateArtifactUploads(input: {
  index: PrivateArtifactUploadIndex;
  stores: ReadonlyMap<PrivateArtifact['storage'], PrivateObjectContent>;
  signers: ReadonlyMap<PrivateArtifact['storage'], PrivateArtifactUploadSigner>;
  active: PrivateArtifact['storage'];
}) {
  const { index } = input;
  const content = createPrivateArtifactContent(input);
  return {
    async reserve(
      scope: ArtifactScope & { idempotencyKey: string },
      metadata: Pick<PrivateArtifact, 'sha256' | 'byteLength' | 'contentType'>,
      expiresInSeconds: number,
      signal: AbortSignal,
    ) {
      signal.throwIfAborted();
      if (
        !/^[a-zA-Z0-9_-]{1,128}$/.test(scope.idempotencyKey) ||
        !/^[a-f0-9]{64}$/.test(metadata.sha256) ||
        !allowedTypes.has(metadata.contentType) ||
        !Number.isSafeInteger(metadata.byteLength) ||
        metadata.byteLength < 1 ||
        metadata.byteLength > MAX_PRIVATE_MEDIA_BYTES ||
        !Number.isInteger(expiresInSeconds) ||
        expiresInSeconds < 1 ||
        expiresInSeconds > 900
      ) {
        throw new Error('Invalid private upload reservation.');
      }
      const artifact = await index.reserveOutput(
        {
          ...scope,
          idempotencyKey: CLIENT_UPLOAD_KEY_PREFIX + scope.idempotencyKey,
        },
        {
          storage: input.active,
          sha256: metadata.sha256,
          byteLength: metadata.byteLength,
          contentType: metadata.contentType,
        },
        signal,
      );
      assertArtifactGrant(scope, artifact.storage, { artifact, expiresInSeconds });
      if (
        artifact.sha256 !== metadata.sha256 ||
        artifact.byteLength !== metadata.byteLength ||
        artifact.contentType !== metadata.contentType
      ) {
        throw new Error('Private upload conflicts with its reserved revision.');
      }
      const signer = input.signers.get(artifact.storage);
      if (!signer || signer.provider !== artifact.storage) throw new Error('Private upload signing is unavailable.');
      const access = await signer.signUpload(
        privateArtifactKey(artifact.revision),
        {
          byteLength: artifact.byteLength,
          contentType: artifact.contentType,
          expiresInSeconds,
        },
        signal,
      );
      signal.throwIfAborted();
      const url = new URL(access.url);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Invalid upload URL.');
      return { artifactId: artifact.revision.artifactId, ...access };
    },

    async finalize(scope: ArtifactScope, artifactId: string, signal: AbortSignal) {
      signal.throwIfAborted();
      if (!uuid.test(artifactId)) throw new Error('Invalid private upload identity.');
      const artifact = await index.findUpload(scope, artifactId, signal);
      if (!artifact || artifact.revision.artifactId !== artifactId) throw new Error('Private upload is unavailable.');
      assertArtifactGrant(scope, artifact.storage, { artifact, expiresInSeconds: 60 });
      await content.read(artifact, MAX_PRIVATE_MEDIA_BYTES, signal);
      await index.markReady(artifact, signal);
      return { artifactId };
    },
  };
}

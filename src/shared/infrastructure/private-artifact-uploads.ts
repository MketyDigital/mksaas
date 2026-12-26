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
  verifyArtifactBytes,
} from './private-artifacts';
import { readPrivateObject } from './read-private-object';
import { studioUploadByteLimit } from './studio-upload-limits';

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

type UploadMetadata = Pick<PrivateArtifact, 'sha256' | 'byteLength' | 'contentType'>;

function validUpload(scope: ArtifactScope, key: string, metadata: UploadMetadata, maxBytes: number): boolean {
  return (
    /^[a-zA-Z0-9_-]{1,128}$/.test(key) &&
    /^[a-f0-9]{64}$/.test(metadata.sha256) &&
    (allowedTypes.has(metadata.contentType) || (scope.product === 'studio' && metadata.contentType === 'video/mp4' && process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED === 'true')) &&
    Number.isSafeInteger(metadata.byteLength) &&
    metadata.byteLength > 0 &&
    metadata.byteLength <= maxBytes
  );
}

export function createPrivateArtifactUploads(input: {
  index: PrivateArtifactUploadIndex;
  stores: ReadonlyMap<PrivateArtifact['storage'], PrivateObjectContent>;
  signers: ReadonlyMap<PrivateArtifact['storage'], PrivateArtifactUploadSigner>;
  active: PrivateArtifact['storage'];
}) {
  const { index } = input;
  const content = createPrivateArtifactContent(input);
  async function reserveRevision(
    scope: ArtifactScope & { idempotencyKey: string },
    metadata: UploadMetadata,
    expiresInSeconds: number,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    if (
      !validUpload(scope, scope.idempotencyKey, metadata, MAX_PRIVATE_MEDIA_BYTES) ||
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
    return artifact;
  }

  /** Internal caller owns the buffer until completion. Still verifies size and
   * digest before reserving or writing, then verifies the immutable object. */
  async function uploadBuffered(
    scope: ArtifactScope & { idempotencyKey: string },
    metadata: UploadMetadata,
    bytes: ArrayBuffer,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    if (!validUpload(scope, scope.idempotencyKey, metadata, scope.product === 'studio' ? studioUploadByteLimit() : 8_000_000)) {
      throw new Error('Invalid bounded private upload.');
    }
    await verifyArtifactBytes(metadata, bytes);
    const artifact = await reserveRevision(scope, metadata, 60, signal);
    const store = input.stores.get(artifact.storage);
    if (!store || store.provider !== artifact.storage) throw new Error('Private upload storage is unavailable.');
    signal.throwIfAborted();
    await store.putIfAbsent(
      privateArtifactKey(artifact.revision),
      new Uint8Array(bytes),
      artifact.contentType,
      signal,
    );
    await content.verify(artifact, signal);
    await index.markReady(artifact, signal);
    return { artifactId: artifact.revision.artifactId };
  }

  return {
    uploadBuffered,
    async uploadThroughServer(
      scope: ArtifactScope & { idempotencyKey: string },
      metadata: UploadMetadata,
      body: ReadableStream<Uint8Array>,
      signal: AbortSignal,
    ) {
      // This path buffers within a smaller ceiling than direct object uploads.
      if (!validUpload(scope, scope.idempotencyKey, metadata, 8_000_000)) {
        await body.cancel().catch(() => {});
        throw new Error('Invalid bounded private upload.');
      }
      const bytes = await readPrivateObject(body, undefined, metadata.byteLength, signal);
      return uploadBuffered(scope, metadata, bytes, signal);
    },

    async reserve(
      scope: ArtifactScope & { idempotencyKey: string },
      metadata: UploadMetadata,
      expiresInSeconds: number,
      signal: AbortSignal,
    ) {
      const artifact = await reserveRevision(scope, metadata, expiresInSeconds, signal);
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
      await content.verify(artifact, signal);
      await index.markReady(artifact, signal);
      return { artifactId };
    },
  };
}

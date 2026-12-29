import {
  type ArtifactScope,
  assertArtifactGrant,
  type PrivateArtifact,
  privateArtifactKey,
  verifyArtifactBytes,
} from './private-artifacts';
import { STUDIO_LARGE_UPLOAD_BYTES } from './studio-upload-limits';

export const CLIENT_UPLOAD_KEY_PREFIX = 'client-upload:';

export const MAX_PRIVATE_MEDIA_BYTES = 24_000_000;

export interface PrivateObjectContent {
  readonly provider: PrivateArtifact['storage'];
  read(key: string, maxBytes: number, signal: AbortSignal): Promise<ArrayBuffer>;
  verify?(key: string, expected: Pick<PrivateArtifact, 'byteLength' | 'sha256'>, signal: AbortSignal): Promise<void>;
  openVerifiedStream?(key: string, expected: Pick<PrivateArtifact, 'byteLength' | 'sha256'>, signal: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  /** Atomically create the object or report that the key already exists. */
  putIfAbsent(
    key: string,
    bytes: Uint8Array<ArrayBuffer>,
    contentType: string,
    signal: AbortSignal,
  ): Promise<'created' | 'exists'>;
}

type WriteScope = ArtifactScope & { idempotencyKey: string };

export interface PrivateArtifactIndex {
  findReady(scope: ArtifactScope, artifactId: string, signal: AbortSignal): Promise<PrivateArtifact | null>;
  /** Atomically reserve/reuse an output revision for the scoped idempotency key. */
  reserveOutput(
    scope: WriteScope,
    metadata: Omit<PrivateArtifact, 'revision'>,
    signal: AbortSignal,
  ): Promise<PrivateArtifact>;
  markReady(artifact: PrivateArtifact, signal: AbortSignal): Promise<void>;
}

const mediaTypes = new Set(['image/png', 'audio/wav', 'audio/mpeg']);

function isAllowedWorkspaceArtifact(scope: WriteScope, mimeType: string): boolean {
  if (scope.product !== 'ai-workspace') return false;
  if (mimeType === 'application/octet-stream') {
    return /^workspace-original:[a-f0-9]{64}$/.test(scope.idempotencyKey) &&
      process.env.MKETY_WORKSPACE_ORIGINAL_FILES_ENABLED === 'true';
  }
  return mimeType === 'application/zip' &&
    /^workspace-builder-source:[a-f0-9]{64}$/.test(scope.idempotencyKey) &&
    process.env.MKETY_WORKSPACE_SANDBOX_TASK_API_ENABLED === 'true';
}


export function createPrivateArtifactContent(input: {
  index: PrivateArtifactIndex;
  stores: ReadonlyMap<PrivateArtifact['storage'], PrivateObjectContent>;
  active: PrivateArtifact['storage'];
}) {
  function storeFor(artifact: PrivateArtifact) {
    const store = input.stores.get(artifact.storage);
    if (!store || store.provider !== artifact.storage) throw new Error('Private artifact storage is unavailable.');
    return store;
  }

  async function read(artifact: PrivateArtifact, maxBytes: number, signal: AbortSignal): Promise<ArrayBuffer> {
    signal.throwIfAborted();
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1 ||
      maxBytes > MAX_PRIVATE_MEDIA_BYTES ||
      !Number.isSafeInteger(artifact.byteLength) ||
      artifact.byteLength < 1 ||
      artifact.byteLength > maxBytes
    ) {
      throw new Error('Private artifact exceeds the read limit.');
    }
    const bytes = await storeFor(artifact).read(privateArtifactKey(artifact.revision), artifact.byteLength, signal);
    await verifyArtifactBytes(artifact, bytes);
    signal.throwIfAborted();
    return bytes;
  }

  async function verify(artifact: PrivateArtifact, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const store = storeFor(artifact);
    if (artifact.byteLength > MAX_PRIVATE_MEDIA_BYTES && (artifact.revision.product !== 'studio' ||
        artifact.storage !== 'azure-blob' || artifact.contentType !== 'video/mp4' ||
        artifact.byteLength > STUDIO_LARGE_UPLOAD_BYTES || process.env.MKETY_STUDIO_LARGE_TRANSFERS_ENABLED !== 'true')) {
      throw new Error('Private artifact exceeds verification limit.');
    }
    if (store.verify) await store.verify(privateArtifactKey(artifact.revision), artifact, signal);
    else await read(artifact, MAX_PRIVATE_MEDIA_BYTES, signal);
    signal.throwIfAborted();
  }

  return {
    async resolve(scope: ArtifactScope, artifactId: string, signal: AbortSignal): Promise<PrivateArtifact> {
      signal.throwIfAborted();
      const artifact = await input.index.findReady(scope, artifactId, signal);
      if (!artifact || artifact.revision.artifactId !== artifactId) throw new Error('Private artifact is unavailable.');
      assertArtifactGrant(scope, artifact.storage, { artifact, expiresInSeconds: 60 });
      return artifact;
    },

    read,

    verify,
    async openLargeStudioStream(artifact: PrivateArtifact, signal: AbortSignal) {
      if (process.env.MKETY_STUDIO_LARGE_TRANSFERS_ENABLED !== 'true' || artifact.revision.product !== 'studio' ||
          artifact.storage !== 'azure-blob' || artifact.contentType !== 'video/mp4' ||
          artifact.byteLength <= MAX_PRIVATE_MEDIA_BYTES || artifact.byteLength > STUDIO_LARGE_UPLOAD_BYTES) throw new Error('Large Studio transfer unavailable.');
      const store = storeFor(artifact);
      if (!store.openVerifiedStream) throw new Error('Large Studio transfer unavailable.');
      return store.openVerifiedStream(privateArtifactKey(artifact.revision), artifact, signal);
    },
    async store(
      scope: WriteScope,
      output: { bytes: Uint8Array; mimeType: string },
      signal: AbortSignal,
    ): Promise<string> {
      signal.throwIfAborted();
      if (
        scope.idempotencyKey.startsWith(CLIENT_UPLOAD_KEY_PREFIX) ||
        (!mediaTypes.has(output.mimeType) && !isAllowedWorkspaceArtifact(scope, output.mimeType) && !(output.mimeType === 'video/mp4' && scope.product === 'studio' && /^studio-output:[a-f0-9-]{36}:[a-f0-9]{64}$/.test(scope.idempotencyKey)) && !(output.mimeType === 'application/json' &&
          /^derived-result:[a-f0-9-]{36}$/.test(scope.idempotencyKey))) ||
        output.bytes.byteLength < 1 ||
        output.bytes.byteLength > MAX_PRIVATE_MEDIA_BYTES
      ) {
        throw new Error('Private media output is invalid.');
      }
      const bytes = new Uint8Array(output.bytes);
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const sha256 = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
      const artifact = await input.index.reserveOutput(
        scope,
        {
          storage: input.active,
          sha256,
          byteLength: bytes.byteLength,
          contentType: output.mimeType,
        },
        signal,
      );
      // An existing revision remains bound to its original store after a switch.
      assertArtifactGrant(scope, artifact.storage, { artifact, expiresInSeconds: 60 });
      if (
        artifact.sha256 !== sha256 ||
        artifact.byteLength !== bytes.byteLength ||
        artifact.contentType !== output.mimeType
      ) {
        throw new Error('Private media output conflicts with its reserved revision.');
      }
      const key = privateArtifactKey(artifact.revision);
      signal.throwIfAborted();
      await storeFor(artifact).putIfAbsent(key, bytes, artifact.contentType, signal);
      await verify(artifact, signal);
      await input.index.markReady(artifact, signal);
      return artifact.revision.artifactId;
    },
  };
}

import type { Database } from '@/shared/db';
import { createAzureBlobArtifactContent } from '@/shared/infrastructure/azure-blob-artifact-content';
import { createAzureStorageTokenSource } from '@/shared/infrastructure/azure-storage-identity';
import { createAzureStudioBlockUpload } from '@/shared/infrastructure/azure-studio-block-upload';
import type { PrivateObjectContent } from '@/shared/infrastructure/private-artifact-content';

import { createPrivateMediaCapabilities } from './private-media-capabilities';

/** Reuse the shared worker's active Blob location, with the application's own
 * narrowly scoped identity. No public storage or automatic R2 fallback.
 * Configuration is server-owned; absence must deny media execution.
 */
export function createStudioPrivateMedia(database: Database, fetcher: typeof fetch = fetch) {
  const account = process.env.MKETY_SHARED_JOB_BLOB_ACCOUNT;
  const container = process.env.MKETY_SHARED_JOB_BLOB_CONTAINER;
  if (!account || !container) throw new Error('Studio private media configuration unavailable.');
  const getStorageToken = createAzureStorageTokenSource('MKETY_STUDIO_STORAGE', fetcher);
  const blob = createAzureBlobArtifactContent({ account, container, getStorageToken, fetcher });
  const stores = new Map<PrivateObjectContent['provider'], PrivateObjectContent>([[blob.provider, blob]]);
  const capabilities = createPrivateMediaCapabilities({ db: database, stores, active: blob.provider, fetcher });
  return {
    media: capabilities.media,
    content: capabilities.content,
    uploads: capabilities.uploads,
    blocks: createAzureStudioBlockUpload({ account, container, getStorageToken, fetcher }),
    probeStorage: { account, container, getStorageToken, fetcher },
    transcription: capabilities.transcription,
    /** Read-only preflight before paid generation. A private reachable container
     * is necessary but not proof of write RBAC; real write acceptance is P6.00.
     */
    async prepare(signal: AbortSignal) {
      const token = await getStorageToken(signal);
      const response = await fetcher(`https://${account}.blob.core.windows.net/${container}?restype=container`, {
        method: 'HEAD', redirect: 'error', signal,
        headers: { Authorization: `Bearer ${token}`, 'x-ms-version': '2023-11-03', 'x-ms-date': new Date().toUTCString() },
      });
      await response.body?.cancel().catch(() => {});
      signal.throwIfAborted();
      if (response.status !== 200 || response.headers.has('x-ms-blob-public-access')) {
        throw new Error('Studio private container unavailable.');
      }
    },
  };
}

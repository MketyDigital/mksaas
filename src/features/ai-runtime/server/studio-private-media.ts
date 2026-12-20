import type { Database } from '@/shared/db';
import { createAzureBlobArtifactContent } from '@/shared/infrastructure/azure-blob-artifact-content';
import type { PrivateObjectContent } from '@/shared/infrastructure/private-artifact-content';

import { createPrivateMediaCapabilities } from './private-media-capabilities';

/** Reuse the shared worker's active Blob location, with the application's own
 * narrowly scoped managed identity. No public storage or automatic R2 fallback.
 * Configuration is server-owned; absence must deny media execution.
 */
export function createStudioPrivateMedia(database: Database, fetcher: typeof fetch = fetch) {
  const account = process.env.MKETY_SHARED_JOB_BLOB_ACCOUNT;
  const container = process.env.MKETY_SHARED_JOB_BLOB_CONTAINER;
  const identity = process.env.MKETY_STUDIO_STORAGE_CLIENT_ID;
  if (!account || !container || (identity && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(identity))) {
    throw new Error('Studio private media configuration unavailable.');
  }
  let credential: import('@azure/identity').ManagedIdentityCredential | undefined;
  async function getStorageToken(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!credential) {
      const { ManagedIdentityCredential } = await import('@azure/identity');
      credential = identity ? new ManagedIdentityCredential({ clientId: identity }) : new ManagedIdentityCredential();
    }
    const token = await credential.getToken('https://storage.azure.com/.default', { abortSignal: signal });
    signal.throwIfAborted();
    if (!token?.token) throw new Error('Studio storage identity unavailable.');
    return token.token;
  }
  const blob = createAzureBlobArtifactContent({ account, container, getStorageToken, fetcher });
  const stores = new Map<PrivateObjectContent['provider'], PrivateObjectContent>([[blob.provider, blob]]);
  const capabilities = createPrivateMediaCapabilities({ db: database, stores, active: blob.provider, fetcher });
  return {
    media: capabilities.media,
    content: capabilities.content,
    uploads: capabilities.uploads,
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

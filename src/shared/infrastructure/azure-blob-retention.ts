import { MAX_PRIVATE_MEDIA_BYTES } from './private-artifact-content';
import { type PrivateArtifact, privateArtifactKey, verifyArtifactBytes } from './private-artifacts';
import { readPrivateObject } from './read-private-object';

/** Separate deletion worker identity, exact approved location and verified bytes.
 * A lost/ambiguous response or 404 is never accepted as successful deletion.
 */
export function createAzureBlobRetention(config: {
  account: string; container: string; product?: 'studio' | 'ai-workspace'; getStorageToken(signal: AbortSignal): Promise<string>; fetcher?: typeof fetch;
}) {
  if (!/^[a-z0-9]{3,24}$/.test(config.account) ||
    !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(config.container)) throw new Error('Invalid retention store.');
  return async (artifact: PrivateArtifact, review: { account: string; container: string }, signal: AbortSignal) => {
    if (artifact.revision.product !== (config.product ?? 'studio') || artifact.storage !== 'azure-blob' ||
      review.account !== config.account || review.container !== config.container ||
      artifact.byteLength < 1 || artifact.byteLength > MAX_PRIVATE_MEDIA_BYTES) throw new Error('Retention location or scope mismatch.');
    const url = `https://${config.account}.blob.core.windows.net/${config.container}/${privateArtifactKey(artifact.revision)}`;
    const token = await config.getStorageToken(signal);
    signal.throwIfAborted();
    const headers = { Authorization: `Bearer ${token}`, 'x-ms-version': '2023-11-03', 'x-ms-date': new Date().toUTCString() };
    const fetcher = config.fetcher ?? fetch;
    const response = await fetcher(url, { method: 'GET', headers, redirect: 'error', signal });
    const tag = response.headers.get('etag');
    if (response.status !== 200 || !response.body || !tag || !/^"[^"\r\n]+"$/.test(tag)) {
      await response.body?.cancel().catch(() => {});
      throw new Error('Retention object verification unavailable.');
    }
    const length = response.headers.get('content-length');
    const bytes = await readPrivateObject(response.body, length === null ? undefined : Number(length), artifact.byteLength, signal);
    await verifyArtifactBytes(artifact, bytes);
    signal.throwIfAborted();
    const deleted = await fetcher(url, { method: 'DELETE', headers: { ...headers, 'If-Match': tag }, redirect: 'error', signal });
    await deleted.body?.cancel().catch(() => {});
    if (deleted.status !== 202) throw new Error('Retention deletion requires reconciliation.');
  };
}

import { studioStagingPath } from './studio-direct-upload';

/** Only the dedicated staging container may be deleted. A missing ordinary
 * GET is not proof that uncommitted blocks are gone. Check both block lists. */
export async function cleanupAzureStudioStaging(config: {
  account: string; stagingContainer: string; artifactContainer: string;
  tenantId: string; sessionId: string;
  getStorageToken(signal: AbortSignal): Promise<string>; fetcher?: typeof fetch;
}, signal: AbortSignal) {
  const container = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/;
  if (!/^[a-z0-9]{3,24}$/.test(config.account) || !container.test(config.stagingContainer) ||
      !container.test(config.artifactContainer) || config.stagingContainer === config.artifactContainer) throw new Error('Staging cleanup unavailable.');
  const url = 'https://' + config.account + '.blob.core.windows.net/' + config.stagingContainer + '/' +
    studioStagingPath(config.tenantId, config.sessionId);
  const token = await config.getStorageToken(signal);
  async function request(method: string, suffix = '') {
    signal.throwIfAborted();
    const response = await (config.fetcher ?? fetch)(url + suffix, { method, signal, redirect: 'error', cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token, 'x-ms-version': '2023-11-03', 'x-ms-date': new Date().toUTCString() } });
    const absent = response.status === 404 && response.headers.get('x-ms-error-code') === 'BlobNotFound';
    await response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    return { status: response.status, absent };
  }
  const removed = await request('DELETE');
  if (removed.status !== 202 && !removed.absent) throw new Error('Staging cleanup unavailable.');
  const blocks = await request('GET', '?comp=blocklist&blocklisttype=all');
  if (!blocks.absent) throw new Error('Staging blocks still present.');
  // This establishes absence from active storage, not expiry of soft-delete
  // retention or a supplier invoice credit.
}

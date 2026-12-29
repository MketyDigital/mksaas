import { z } from 'zod';

import { createAzureServiceTokenSource } from '@/shared/infrastructure/azure-storage-identity';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';

const configSchema = z.strictObject({
  subscriptionId: z.uuid(),
  resourceGroup: z.string().regex(/^[A-Za-z0-9_.()-]{1,90}$/),
  accountName: z.string().regex(/^[A-Za-z0-9-]{3,50}$/),
  clientId: z.uuid().optional(),
});
const responseSchema = z.object({ accessToken: z.string().min(16).max(4096).refine((value) => !/[\r\n]/.test(value)) });
const unavailable = () => new Error('Video Indexer access is unavailable.');

/** Obtain an account-scoped Indexer token using the app's explicit identity.
 * Indexer tokens are never persisted or returned to a customer. The caller asks
 * for only the operation-level permission needed for one request.
 */
export function createAzureVideoIndexerAccessTokenProvider(configRaw: unknown, options: {
  getManagementToken?(signal: AbortSignal): Promise<string>;
  fetcher?: typeof fetch;
} = {}) {
  const config = configSchema.parse(configRaw);
  const fetcher = options.fetcher ?? fetch;
  const getManagementToken = options.getManagementToken ?? createAzureServiceTokenSource(
    'MKETY_STUDIO_INDEXER', 'https://management.azure.com/.default', fetcher, false, config.clientId,
  );
  return async (permission: 'read' | 'write', signal: AbortSignal) => {
    signal.throwIfAborted();
    const managementToken = await getManagementToken(signal);
    if (!managementToken || managementToken.length > 8192 || /[\r\n]/.test(managementToken)) throw unavailable();
    const url = new URL('https://management.azure.com/subscriptions/' +
      encodeURIComponent(config.subscriptionId) + '/resourceGroups/' + encodeURIComponent(config.resourceGroup) +
      '/providers/Microsoft.VideoIndexer/accounts/' + encodeURIComponent(config.accountName) + '/generateAccessToken');
    url.searchParams.set('api-version', '2025-04-01');
    const response = await fetcher(url, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal,
      headers: { Authorization: 'Bearer ' + managementToken, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        permissionType: permission === 'write' ? 'Contributor' : 'Reader',
        scope: 'Account',
      }),
    });
    if (response.status !== 200 || !response.body ||
        !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
      await response.body?.cancel().catch(() => {});
      throw unavailable();
    }
    try {
      const body = await readPrivateObject(response.body, undefined, 16_000, signal);
      return responseSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))).accessToken;
    } catch {
      throw unavailable();
    }
  };
}

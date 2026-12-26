import { readPrivateObject } from './read-private-object';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

/** Explicit per-product identity. Never fall back between credential modes. */
export function createAzureServiceTokenSource(prefix: string, scope: 'https://storage.azure.com/.default' | 'https://management.azure.com/.default', fetcher: typeof fetch = fetch, requireClientId = false, configuredClientId?: string) {
  const unavailable = () => new Error(scope === 'https://storage.azure.com/.default' ? 'Azure storage identity unavailable.' : 'Azure management identity unavailable.');
  const mode = process.env[prefix + '_AUTH_MODE'] ?? 'managed-identity';
  const environmentClientId = process.env[prefix + '_CLIENT_ID'];
  if (configuredClientId && environmentClientId !== undefined && configuredClientId !== environmentClientId) throw unavailable();
  const clientId = configuredClientId ?? environmentClientId;
  const tenantId = process.env[prefix + '_TENANT_ID'];
  const secret = process.env[prefix + '_CLIENT_SECRET'];
  if ((clientId && !uuid.test(clientId)) ||
      (mode === 'managed-identity' && (tenantId !== undefined || secret !== undefined || (requireClientId && !clientId))) ||
      (mode === 'client-credentials' && (!clientId || !tenantId || !uuid.test(tenantId) || !secret || secret.length > 4096)) ||
      (mode !== 'managed-identity' && mode !== 'client-credentials')) throw unavailable();

  let credential: import('@azure/identity').ManagedIdentityCredential | undefined;
  let cached: { token: string; until: number } | undefined;
  return async (signal: AbortSignal): Promise<string> => {
    signal.throwIfAborted();
    if (mode === 'managed-identity') {
      if (!credential) {
        const { ManagedIdentityCredential } = await import('@azure/identity');
        credential = clientId ? new ManagedIdentityCredential({ clientId }) : new ManagedIdentityCredential();
      }
      const result = await credential.getToken(scope, { abortSignal: signal });
      signal.throwIfAborted();
      if (!result?.token) throw unavailable();
      return result.token;
    }
    if (cached && cached.until > Date.now()) return cached.token;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    try {
      const response = await fetcher('https://login.microsoftonline.com/' + tenantId + '/oauth2/v2.0/token', {
        method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: deadline,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId!, client_secret: secret!, scope }),
      });
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel().catch(() => {});
        throw unavailable();
      }
      const bytes = await readPrivateObject(response.body, undefined, 32_768, deadline);
      const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Record<string, unknown>;
      deadline.throwIfAborted();
      if (typeof value.access_token !== 'string' || !/^[!-~]{1,16384}$/.test(value.access_token) ||
          typeof value.token_type !== 'string' || value.token_type.toLowerCase() !== 'bearer' ||
          typeof value.expires_in !== 'number' || !Number.isSafeInteger(value.expires_in) ||
          value.expires_in < 1 || value.expires_in > 86400) throw unavailable();
      cached = { token: value.access_token, until: Date.now() + Math.max(0, value.expires_in - 60) * 1000 };
      return value.access_token;
    } catch {
      throw unavailable();
    }
  };
}

export function createAzureStorageTokenSource(prefix: string, fetcher: typeof fetch = fetch, requireClientId = false) {
  return createAzureServiceTokenSource(prefix, 'https://storage.azure.com/.default', fetcher, requireClientId);
}

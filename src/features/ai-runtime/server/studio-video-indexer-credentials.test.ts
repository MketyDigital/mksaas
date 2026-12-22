import { ReadableStream } from 'node:stream/web';

import { createAzureVideoIndexerAccessTokenProvider } from './studio-video-indexer-credentials';

const config = {
  subscriptionId: '11111111-1111-4111-8111-111111111111',
  resourceGroup: 'studio-media',
  accountName: 'studio-indexer',
};
function jsonResponse(value: unknown, status = 200) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(bytes); controller.close(); },
  });
  return {
    status,
    headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null },
    body,
  } as unknown as Response;
}

describe('createAzureVideoIndexerAccessTokenProvider', () => {
  test.each([
    ['write', 'Contributor'],
    ['read', 'Reader'],
  ] as const)('requests account-scoped %s permission through the fixed ARM endpoint', async (permission, permissionType) => {
    const fetcher = jest.fn(async () => jsonResponse({ accessToken: 'opaque-indexer-token-long-enough' }));
    const getManagementToken = jest.fn(async () => 'opaque-management-token');
    const getAccessToken = createAzureVideoIndexerAccessTokenProvider(config, {
      getManagementToken,
      fetcher: fetcher as typeof fetch,
    });

    await expect(getAccessToken(permission, new AbortController().signal)).resolves.toBe('opaque-indexer-token-long-enough');
    expect(getManagementToken).toHaveBeenCalledTimes(1);
    const [rawUrl, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    const url = new URL(String(rawUrl));
    expect(url.origin).toBe('https://management.azure.com');
    expect(url.pathname).toBe(
      '/subscriptions/' + config.subscriptionId + '/resourceGroups/' + config.resourceGroup +
      '/providers/Microsoft.VideoIndexer/accounts/' + config.accountName + '/generateAccessToken',
    );
    expect(url.searchParams.get('api-version')).toBe('2025-04-01');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.credentials).toBe('omit');
    expect(init.cache).toBe('no-store');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer opaque-management-token');
    expect(JSON.parse(String(init.body))).toEqual({ permissionType, scope: 'Account' });
  });

  test('rejects malformed or failed ARM responses with a sanitized error', async () => {
    const getAccessToken = createAzureVideoIndexerAccessTokenProvider(config, {
      getManagementToken: async () => 'opaque-management-token',
      fetcher: (async () => jsonResponse({ accessToken: 'short' })) as typeof fetch,
    });

    await expect(getAccessToken('read', new AbortController().signal)).rejects.toThrow('Video Indexer access is unavailable.');
    await expect(getAccessToken('read', new AbortController().signal)).rejects.not.toThrow('short');
  });

  test('does not request a token when already aborted', async () => {
    const fetcher = jest.fn(async () => jsonResponse({ accessToken: 'opaque-indexer-token-long-enough' }));
    const getManagementToken = jest.fn(async () => 'opaque-management-token');
    const getAccessToken = createAzureVideoIndexerAccessTokenProvider(config, {
      getManagementToken,
      fetcher: fetcher as typeof fetch,
    });
    const controller = new AbortController();
    controller.abort();

    await expect(getAccessToken('read', controller.signal)).rejects.toThrow();
    expect(getManagementToken).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('rejects config with unknown fields', () => {
    expect(() => createAzureVideoIndexerAccessTokenProvider({ ...config, endpoint: 'https://example.com' })).toThrow();
  });
});

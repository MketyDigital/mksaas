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

/** External application hosts use a distinct Indexer identity, never a storage token. */
test('uses explicit portable management credentials and reuses the ARM token for one provider instance', async () => {
  const keys = ['AUTH_MODE', 'CLIENT_ID', 'TENANT_ID', 'CLIENT_SECRET'].map(key => 'MKETY_STUDIO_INDEXER_' + key);
  const previous = keys.map(key => process.env[key]);
  try {
    process.env[keys[0]] = 'client-credentials';
    process.env[keys[1]] = '22222222-2222-4222-8222-222222222222';
    process.env[keys[2]] = '33333333-3333-4333-8333-333333333333';
    process.env[keys[3]] = 'fixture-secret';
    const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(jsonResponse({ access_token: 'fixture-arm-token', token_type: 'Bearer', expires_in: 3600 }))
      .mockImplementation(async () => jsonResponse({ accessToken: 'opaque-indexer-token-long-enough' }));
    const provider = createAzureVideoIndexerAccessTokenProvider(config, { fetcher });
    const signal = new AbortController().signal;
    await expect(provider('read', signal)).resolves.toBe('opaque-indexer-token-long-enough');
    await expect(provider('write', signal)).resolves.toBe('opaque-indexer-token-long-enough');
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(String(fetcher.mock.calls[0][0])).toBe('https://login.microsoftonline.com/' + process.env[keys[2]] + '/oauth2/v2.0/token');
    expect((fetcher.mock.calls[0][1]?.body as URLSearchParams).get('scope')).toBe('https://management.azure.com/.default');
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('authorization')).toBe('Bearer fixture-arm-token');
    expect(() => createAzureVideoIndexerAccessTokenProvider({ ...config, clientId: '44444444-4444-4444-8444-444444444444' }, { fetcher })).toThrow('identity unavailable');
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }
});

import { ReadableStream } from 'node:stream/web';

import type { VideoIndexScope } from './video-index-lifecycle';
import { createAzureVideoIndexerTransport } from './video-indexer-transport';

const source = new Uint8Array([1, 2, 3, 4]);
const scope: VideoIndexScope = {
  product: 'studio',
  tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  contractId: '33333333-3333-4333-8333-333333333333',
  artifactId: '44444444-4444-4444-8444-444444444444',
  revisionId: '55555555-5555-4555-8555-555555555555',
  rightsDecisionId: '66666666-6666-4666-8666-666666666666',
  sourceSha256: '9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a',
  sourceDurationMs: 4000,
  preset: 'standard-video',
  version: 'indexer-v1',
};
const accountId = '77777777-7777-4777-8777-777777777777';
const key = 'a'.repeat(64);
const json = (value: unknown) => {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(bytes); controller.close(); },
  });
  return {
    status: 200,
    headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'application/json' : null },
    body,
  } as unknown as Response;
};

describe('createAzureVideoIndexerTransport', () => {
  test('uploads checksum verified private bytes once and returns the provider id', async () => {
    const fetcher = jest.fn(async () => json({ id: 'provider-video_1' }));
    const getAccessToken = jest.fn(async () => 'opaque-account-token-long-enough');
    const transport = createAzureVideoIndexerTransport({
      location: 'westus2',
      accountId,
      getAccessToken,
      readSource: async () => ({ bytes: source, contentType: 'video/mp4' }),
      fetcher: fetcher as typeof fetch,
    });

    await expect(transport.submit(scope, key, new AbortController().signal)).resolves.toBe('provider-video_1');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [rawUrl, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    const url = new URL(String(rawUrl));
    expect(url.origin).toBe('https://api.videoindexer.ai');
    expect(url.pathname).toBe('/westus2/Accounts/' + accountId + '/Videos');
    expect(url.searchParams.get('privacy')).toBe('Private');
    expect(url.searchParams.get('externalId')).toBe(key);
    expect(url.searchParams.get('accessToken')).toBe('opaque-account-token-long-enough');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.credentials).toBe('omit');
    expect(init.body).toBeTruthy();
    expect(getAccessToken).toHaveBeenCalledWith('write', expect.any(AbortSignal));
  });

  describe('managed Blob ingestion', () => {
    const storage = { account: 'studioprivate', container: 'indexer-source' };
    const managed = {
      kind: 'managed-blob' as const,
      revision: scope,
      storage,
      contentType: 'video/mp4' as const,
      sha256: scope.sourceSha256,
      byteLength: 5_000_000_000,
      versionId: '2026-12-27T11:32:09.1234567Z',
    };
    const signal = () => new AbortController().signal;

    beforeEach(() => {
      jest.replaceProperty(process, 'env', {
        ...process.env,
        MKETY_STUDIO_LARGE_ANALYSIS_ENABLED: 'true',
        MKETY_STUDIO_MANAGED_INDEXER_SOURCE_ENABLED: 'true',
      });
    });
    afterEach(() => jest.restoreAllMocks());

    function fixture(media = managed, managedSourceStorage = storage) {
      const fetcher = jest.fn(async (_url: URL, _init: RequestInit) => json({ id: 'provider-video_1' }));
      const getAccessToken = jest.fn(async () => 'opaque-account-token-long-enough');
      const transport = createAzureVideoIndexerTransport({
        location: 'westus2', accountId, managedSourceStorage, getAccessToken,
        readSource: async () => media, fetcher: fetcher as unknown as typeof fetch,
      });
      return { transport, fetcher, getAccessToken };
    }

    test('dispatches a private version-pinned MP4 by identity, without a SAS or request body', async () => {
      const { transport, fetcher } = fixture();
      await expect(transport.submit(scope, key, signal())).resolves.toBe('provider-video_1');
      expect(fetcher).toHaveBeenCalledTimes(1);
      const [url, init] = fetcher.mock.calls[0]!;
      const blob = new URL(url.searchParams.get('videoUrl')!);
      expect(blob.origin).toBe('https://studioprivate.blob.core.windows.net');
      expect(blob.pathname).toBe(`/indexer-source/private/v1/studio/${scope.tenantId}/${scope.projectId}/${scope.artifactId}/${scope.revisionId}.mp4`);
      expect([...blob.searchParams]).toEqual([['versionid', managed.versionId]]);
      expect(url.searchParams.get('useManagedIdentityToDownloadVideo')).toBe('true');
      expect(url.searchParams.get('privacy')).toBe('Private');
      expect(url.searchParams.get('externalId')).toBe(key);
      expect(init.body).toBeUndefined();
    });

    test.each([
      { revision: { ...scope, tenantId: scope.projectId } },
      { revision: { ...scope, revisionId: scope.artifactId } },
      { sha256: 'b'.repeat(64) },
      { versionId: managed.versionId + '&sig=unexpected' },
      { storage: { ...storage, container: 'other-source' } },
      { byteLength: 30_000_000_001 },
    ])('rejects invalid source evidence before token or provider access (%#)', async (override) => {
      const { transport, fetcher, getAccessToken } = fixture({ ...managed, ...override });
      await expect(transport.submit(scope, key, signal())).rejects.toThrow('unavailable');
      expect(getAccessToken).not.toHaveBeenCalled();
      expect(fetcher).not.toHaveBeenCalled();
    });

    test.each(['MKETY_STUDIO_LARGE_ANALYSIS_ENABLED', 'MKETY_STUDIO_MANAGED_INDEXER_SOURCE_ENABLED'])(
      'requires %s before token or provider access', async (flag) => {
        delete process.env[flag];
        const { transport, fetcher, getAccessToken } = fixture();
        await expect(transport.submit(scope, key, signal())).rejects.toThrow('unavailable');
        expect(getAccessToken).not.toHaveBeenCalled();
        expect(fetcher).not.toHaveBeenCalled();
      },
    );
  });

  test('polls only the pinned provider id and normalizes a processed index', async () => {
    const fetcher = jest.fn(async () => json({
      state: 'Processed',
      accountId: 'provider-account',
      videos: [{
        providerVersion: 'untrusted',
        insights: {
          transcript: [{ text: 'Pass it wide.', instances: [{ start: '00:00:01.000', end: '00:00:02.000' }] }],
          labels: [{ name: 'football', instances: [{ start: '00:00:00.000', end: '00:00:03.000' }] }],
          faces: [{ name: 'private person', instances: [{ start: '00:00:00.000', end: '00:00:01.000' }] }],
        },
      }],
    }));
    const transport = createAzureVideoIndexerTransport({
      location: 'westus2',
      accountId,
      getAccessToken: async () => 'opaque-account-token-long-enough',
      readSource: async () => ({ bytes: source, contentType: 'video/mp4' }),
      fetcher: fetcher as typeof fetch,
    });

    await expect(transport.poll(scope, 'provider-video_1', new AbortController().signal)).resolves.toEqual({
      state: 'completed',
      evidence: {
        sourceSha256: scope.sourceSha256,
        sourceDurationMs: scope.sourceDurationMs,
        preset: scope.preset,
        version: scope.version,
        transcript: [{ startMs: 1000, endMs: 2000, text: 'Pass it wide.' }],
        observations: [{ startMs: 0, endMs: 3000, text: 'football', kind: 'label' }],
      },
    });
    const [rawUrl, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(new URL(String(rawUrl)).pathname).toBe('/westus2/Accounts/' + accountId + '/Videos/provider-video_1/Index');
    expect(init.method).toBe('GET');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test('does not dispatch when private bytes do not match the authorized source digest', async () => {
    const fetcher = jest.fn(async () => json({ id: 'provider-video_1' }));
    const getAccessToken = jest.fn(async () => 'opaque-account-token-long-enough');
    const transport = createAzureVideoIndexerTransport({
      location: 'westus2',
      accountId,
      getAccessToken,
      readSource: async () => ({ bytes: source, contentType: 'video/mp4' }),
      fetcher: fetcher as typeof fetch,
    });

    await expect(transport.submit({ ...scope, sourceSha256: 'b'.repeat(64) }, key, new AbortController().signal)).rejects.toThrow('unavailable');
    expect(fetcher).not.toHaveBeenCalled();
    expect(getAccessToken).not.toHaveBeenCalled();
  });

  test('maps terminal failure to failed and keeps unknown states pending', async () => {
    const fetcher = jest.fn()
      .mockResolvedValueOnce(json({ state: 'Failed' }))
      .mockResolvedValueOnce(json({ state: 'Processing' }));
    const transport = createAzureVideoIndexerTransport({
      location: 'westus2',
      accountId,
      getAccessToken: async () => 'opaque-account-token-long-enough',
      readSource: async () => ({ bytes: source, contentType: 'video/mp4' }),
      fetcher: fetcher as typeof fetch,
    });

    await expect(transport.poll(scope, 'provider-video_1', new AbortController().signal)).resolves.toEqual({ state: 'failed' });
    await expect(transport.poll(scope, 'provider-video_1', new AbortController().signal)).resolves.toEqual({ state: 'pending' });
  });
});

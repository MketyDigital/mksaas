import { ReadableStream } from 'node:stream/web';

import { createAzureVideoIndexerTransport } from './video-indexer-transport';
import type { VideoIndexScope } from './video-index-lifecycle';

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

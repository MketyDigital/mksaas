import { ReadableStream } from 'node:stream/web';
import { createHash } from 'node:crypto';

import { createStudioVideoIndexerRuntime } from './studio-video-indexer-runtime';
import type { VideoIndexScope } from '@/shared/media/video-index-lifecycle';

const config = {
  enabled: true,
  location: 'westus2',
  accountId: '77777777-7777-4777-8777-777777777777',
  subscriptionId: '11111111-1111-4111-8111-111111111111',
  resourceGroup: 'studio-media',
  accountName: 'studio-indexer',
};
const bytes = new Uint8Array([1, 2, 3, 4]);
const scope: VideoIndexScope = {
  product: 'studio',
  tenantId: '22222222-2222-4222-8222-222222222222',
  projectId: '33333333-3333-4333-8333-333333333333',
  contractId: '44444444-4444-4444-8444-444444444444',
  artifactId: '55555555-5555-4555-8555-555555555555',
  revisionId: '66666666-6666-4666-8666-666666666666',
  rightsDecisionId: '88888888-8888-4888-8888-888888888888',
  sourceSha256: createHash('sha256').update(bytes).digest('hex'),
  sourceDurationMs: 4000,
  preset: 'standard-video',
  version: 'indexer-v1',
};
function jsonResponse(value: unknown) {
  const data = new TextEncoder().encode(JSON.stringify(value));
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(data); controller.close(); },
  });
  return {
    status: 200,
    headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? 'application/json' : null },
    body,
  } as unknown as Response;
}

describe('createStudioVideoIndexerRuntime', () => {
  test('disabled configuration does not create credentials or dispatch', () => {
    const getManagementToken = jest.fn(async () => 'opaque-management-token');
    const fetcher = jest.fn(async () => jsonResponse({ id: 'provider-video_1' }));
    expect(createStudioVideoIndexerRuntime({ enabled: false }, {
      readSource: async () => ({ bytes, contentType: 'video/mp4' }),
      getManagementToken,
      fetcher: fetcher as typeof fetch,
    })).toBeNull();
    expect(getManagementToken).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('enabled configuration obtains an account token and submits only private verified bytes', async () => {
    const fetcher = jest.fn()
      .mockResolvedValueOnce(jsonResponse({ accessToken: 'opaque-indexer-token-long-enough' }))
      .mockResolvedValueOnce(jsonResponse({ id: 'provider-video_1' }));
    const getManagementToken = jest.fn(async () => 'opaque-management-token');
    const runtime = createStudioVideoIndexerRuntime(config, {
      readSource: async () => ({ bytes, contentType: 'video/mp4' }),
      getManagementToken,
      fetcher: fetcher as typeof fetch,
    });

    await expect(runtime?.submit(scope, 'a'.repeat(64), new AbortController().signal)).resolves.toBe('provider-video_1');
    expect(getManagementToken).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [armRawUrl, armInit] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    const armUrl = new URL(String(armRawUrl));
    expect(armUrl.origin).toBe('https://management.azure.com');
    expect(armInit.method).toBe('POST');
    expect(JSON.parse(String(armInit.body))).toEqual({ permissionType: 'Contributor', scope: 'Account' });
    const [indexerRawUrl, indexerInit] = fetcher.mock.calls[1] as unknown as [URL, RequestInit];
    const indexerUrl = new URL(String(indexerRawUrl));
    expect(indexerUrl.origin).toBe('https://api.videoindexer.ai');
    expect(indexerUrl.searchParams.get('privacy')).toBe('Private');
    expect(indexerInit.method).toBe('POST');
  });

  test('enabled config rejects missing account settings before making requests', () => {
    const fetcher = jest.fn();
    expect(() => createStudioVideoIndexerRuntime({ enabled: true }, {
      readSource: async () => ({ bytes, contentType: 'video/mp4' }),
      fetcher: fetcher as typeof fetch,
    })).toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

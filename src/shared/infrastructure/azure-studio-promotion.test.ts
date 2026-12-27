/** @jest-environment node */
import { createHash } from 'node:crypto';

import { inspectAzureStudioPromotion, promoteAzureStudioStaging } from './azure-studio-promotion';
import type { StudioLargeMediaManifest } from './studio-large-media-plan';

const tenantId = '00000000-0000-4000-8000-000000000001';
const sessionId = '00000000-0000-4000-8000-000000000002';
const bytes = new TextEncoder().encode('0000ftyp0000fixture');
const sha = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const missingBlob = () => new Response(null, { status: 404, headers: { 'x-ms-error-code': 'BlobNotFound' } });
const manifest: StudioLargeMediaManifest = { version: 2, contentType: 'video/mp4',
  byteLength: bytes.length, sha256: sha(bytes), chunkSha256: [sha(bytes)] };
const artifact = { revision: { product: 'studio' as const, tenantId, projectId: sessionId,
  artifactId: tenantId, revisionId: sessionId }, storage: 'azure-blob' as const,
  contentType: 'video/mp4', byteLength: bytes.length, sha256: sha(bytes) };
const writeGrantFixture = () => {
  const now = Date.now();
  return {
    writeExpiresAt: new Date(now + 60_000),
    getWriteDelegationKey: jest.fn(async () => ({ objectId: tenantId, tenantId, service: 'b' as const,
      version: '2023-11-03', startsAt: new Date(now - 60_000).toISOString(),
      expiresAt: new Date(now + 120_000).toISOString(), value: Buffer.alloc(32, 1).toString('base64') })),
  };
};

it('copies only a pinned source and uses a single claim-bounded write grant for the exact destination', async () => {
  const credentials = writeGrantFixture();
  const calls: string[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    calls.push(method + ':' + (url.searchParams.get('comp') ?? (url.pathname.startsWith('/staging/') ? 'source' : 'destination')));
    if (method === 'PUT') {
      expect(url.pathname).toBe(`/artifacts/private/v1/studio/${tenantId}/${sessionId}/${tenantId}/${sessionId}`);
      expect(url.searchParams.get('sp')).toBe('w');
      expect(url.searchParams.get('sr')).toBe('b');
      expect(url.searchParams.get('spr')).toBe('https');
      expect(url.searchParams.get('se')).toBe(credentials.writeExpiresAt.toISOString());
      expect(url.searchParams.get('sig')).toBeTruthy();
      expect(headers.has('authorization')).toBe(false);
    } else {
      expect(headers.get('authorization')).toBe('Bearer fixture');
      expect(url.searchParams.has('sig')).toBe(false);
    }
    if (method === 'HEAD') return missingBlob();
    if (method === 'GET' && url.pathname.startsWith('/staging/')) {
      expect(headers.get('if-match')).toBe('"source-etag"');
      return new Response(bytes, { headers: { etag: '"source-etag"', 'content-length': String(bytes.length) } });
    }
    if (method === 'PUT' && url.searchParams.get('comp') === 'block') return new Response(null, { status: 201 });
    if (method === 'PUT' && url.searchParams.get('comp') === 'blocklist') {
      expect(headers.get('if-none-match')).toBe('*');
      return new Response(null, { status: 201, headers: { etag: '"dest-etag"' } });
    }
    expect(headers.get('if-match')).toBe('"dest-etag"');
    return new Response(bytes, { headers: { etag: '"dest-etag"', 'content-length': String(bytes.length) } });
  }) as typeof fetch;
  const config = { account: 'testaccount', stagingContainer: 'staging', artifactContainer: 'artifacts',
    sessionId, sourceEtag: '"source-etag"', artifact, manifest, getStorageToken: async () => 'fixture', fetcher, ...credentials };
  await expect(promoteAzureStudioStaging(config, new AbortController().signal)).resolves.toEqual({ etag: '"dest-etag"' });
  expect(calls).toEqual(['HEAD:destination', 'GET:source', 'PUT:block', 'PUT:blocklist', 'GET:destination']);
  expect(credentials.getWriteDelegationKey).toHaveBeenCalledTimes(1);
});

it('never commits a corrupt staging object', async () => {
  const calls: string[] = [];
  const corrupt = bytes.slice();
  corrupt[10] = 1;
  const fetcher = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(init?.method ?? 'GET');
    if (init?.method === 'HEAD') return missingBlob();
    return new Response(corrupt, { headers: { etag: '"source"', 'content-length': String(bytes.length) } });
  }) as typeof fetch;
  await expect(promoteAzureStudioStaging({ account: 'testaccount', stagingContainer: 'staging',
    artifactContainer: 'artifacts', sessionId, sourceEtag: '"source"', artifact, manifest,
    getStorageToken: async () => 'fixture', fetcher, ...writeGrantFixture() }, new AbortController().signal)).rejects.toThrow('checksum');
  expect(calls).toEqual(['HEAD', 'GET']);
});

it('does not start a promotion when the destination container is missing', async () => {
  const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>().mockResolvedValue(
    new Response(null, { status: 404, headers: { 'x-ms-error-code': 'ContainerNotFound' } }),
  );
  await expect(promoteAzureStudioStaging({ account: 'testaccount', stagingContainer: 'staging',
    artifactContainer: 'artifacts', sessionId, sourceEtag: '"source"', artifact, manifest,
    getStorageToken: async () => 'fixture', fetcher, ...writeGrantFixture() }, new AbortController().signal)).rejects.toThrow('unavailable');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1]?.method).toBe('HEAD');
});

it('does not commit when the original claim expires after staging blocks', async () => {
  const now = Date.now();
  const credentials = writeGrantFixture();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
  try {
    const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(missingBlob())
      .mockResolvedValueOnce(new Response(bytes, { headers: { etag: '"source"', 'content-length': String(bytes.length) } }))
      .mockImplementationOnce(async () => {
        clock.mockReturnValue(credentials.writeExpiresAt.getTime());
        return new Response(null, { status: 201 });
      });
    await expect(promoteAzureStudioStaging({ account: 'testaccount', stagingContainer: 'staging',
      artifactContainer: 'artifacts', sessionId, sourceEtag: '"source"', artifact, manifest,
      getStorageToken: async () => 'fixture', fetcher, ...credentials }, new AbortController().signal)).rejects.toThrow('unavailable');
    expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual(['HEAD', 'GET', 'PUT']);
    expect(new URL(String(fetcher.mock.calls[2][0])).searchParams.get('comp')).toBe('block');
  } finally {
    clock.mockRestore();
  }
});

it('recovers only pinned, checksum-verified destination bytes without touching staging', async () => {
  const signal = new AbortController().signal;
  const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>().mockImplementation(async (input, init) => {
    expect(new URL(String(input)).pathname).toMatch(/^\/artifacts\//);
    if (init?.method === 'HEAD') return new Response(null, { headers: { etag: '"dest"' } });
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('if-match')).toBe('"dest"');
    return new Response(bytes, { headers: { etag: '"dest"', 'content-length': String(bytes.length) } });
  });
  const config = { account: 'testaccount', artifactContainer: 'artifacts', artifact, manifest,
    getStorageToken: async () => 'fixture', fetcher };
  await expect(inspectAzureStudioPromotion(config, signal)).resolves.toBe('verified');
  expect(fetcher).toHaveBeenCalledTimes(2);

  const corrupt = bytes.slice();
  corrupt[10] = 1;
  fetcher.mockResolvedValueOnce(new Response(null, { headers: { etag: '"dest"' } }))
    .mockResolvedValueOnce(new Response(corrupt, { headers: { etag: '"dest"', 'content-length': String(bytes.length) } }));
  await expect(inspectAzureStudioPromotion(config, signal)).rejects.toThrow('checksum');
  const missing = (code = 'BlobNotFound') => new Response(null, { status: 404, headers: { 'x-ms-error-code': code } });
  fetcher.mockResolvedValueOnce(missing('ContainerNotFound'));
  await expect(inspectAzureStudioPromotion(config, signal)).rejects.toThrow('unavailable');

  fetcher.mockResolvedValueOnce(missing()).mockResolvedValueOnce(new Response('<BlockList/>'));
  await expect(inspectAzureStudioPromotion(config, signal)).resolves.toBe('block-list-present');
  expect(fetcher).toHaveBeenLastCalledWith(expect.stringMatching(/\?comp=blocklist&blocklisttype=all$/), expect.objectContaining({ method: 'GET' }));

  fetcher.mockResolvedValueOnce(missing()).mockResolvedValueOnce(missing());
  await expect(inspectAzureStudioPromotion(config, signal)).resolves.toBe('blob-not-found-on-both-reads');
  fetcher.mockResolvedValueOnce(missing()).mockResolvedValueOnce(missing('ContainerNotFound'));
  await expect(inspectAzureStudioPromotion(config, signal)).rejects.toThrow('unavailable');
  expect(fetcher).toHaveBeenCalledTimes(11);
});

/** @jest-environment node */
import { createHash } from 'node:crypto';

import { promoteAzureStudioStaging } from './azure-studio-promotion';
import type { StudioLargeMediaManifest } from './studio-large-media-plan';

const tenantId = '00000000-0000-4000-8000-000000000001';
const sessionId = '00000000-0000-4000-8000-000000000002';
const bytes = new TextEncoder().encode('0000ftyp0000fixture');
const sha = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const manifest: StudioLargeMediaManifest = { version: 2, contentType: 'video/mp4',
  byteLength: bytes.length, sha256: sha(bytes), chunkSha256: [sha(bytes)] };
const artifact = { revision: { product: 'studio' as const, tenantId, projectId: sessionId,
  artifactId: tenantId, revisionId: sessionId }, storage: 'azure-blob' as const,
  contentType: 'video/mp4', byteLength: bytes.length, sha256: sha(bytes) };

it('copies only a pinned source and verifies the immutable destination before returning', async () => {
  const calls: string[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    calls.push(method + ':' + (url.searchParams.get('comp') ?? (url.pathname.startsWith('/staging/') ? 'source' : 'destination')));
    if (method === 'HEAD') return new Response(null, { status: 404 });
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
    sessionId, sourceEtag: '"source-etag"', artifact, manifest, getStorageToken: async () => 'fixture', fetcher };
  await expect(promoteAzureStudioStaging(config, new AbortController().signal)).resolves.toEqual({ etag: '"dest-etag"' });
  expect(calls).toEqual(['HEAD:destination', 'GET:source', 'PUT:block', 'PUT:blocklist', 'GET:destination']);
});

it('never commits a corrupt staging object', async () => {
  const calls: string[] = [];
  const corrupt = bytes.slice();
  corrupt[10] = 1;
  const fetcher = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(init?.method ?? 'GET');
    if (init?.method === 'HEAD') return new Response(null, { status: 404 });
    return new Response(corrupt, { headers: { etag: '"source"', 'content-length': String(bytes.length) } });
  }) as typeof fetch;
  await expect(promoteAzureStudioStaging({ account: 'testaccount', stagingContainer: 'staging',
    artifactContainer: 'artifacts', sessionId, sourceEtag: '"source"', artifact, manifest,
    getStorageToken: async () => 'fixture', fetcher }, new AbortController().signal)).rejects.toThrow('checksum');
  expect(calls).toEqual(['HEAD', 'GET']);
});

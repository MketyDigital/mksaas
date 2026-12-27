import { createHash } from 'node:crypto';
import { ReadableStream } from 'node:stream/web';

import type { PrivateArtifact } from './private-artifacts';
import { prepareStudioIndexerBlobSource, verifyStudioIndexerBlobSource } from './studio-indexer-blob-source';

const hash = (input: Uint8Array | string) => createHash('sha256').update(input).digest('hex');
const bytes = new TextEncoder().encode('0000ftyp0000');
const manifest = { version: 2, contentType: 'video/mp4', byteLength: bytes.length,
  sha256: hash(bytes), chunkSha256: [hash(bytes)] };
const artifact: PrivateArtifact = {
  revision: { product: 'studio', tenantId: 'tenant', projectId: 'project', artifactId: 'artifact', revisionId: 'revision' },
  storage: 'azure-blob', contentType: manifest.contentType, byteLength: manifest.byteLength, sha256: manifest.sha256,
};
const versionId = '2026-12-27T11:32:09.1234567Z';
const storage = { account: 'fixture', container: 'private-media' };

function fixture(overrides: Record<string, string> = {}, payload = bytes) {
  const cancel = jest.fn();
  const fetcher = jest.fn(async (_url: URL, _init: RequestInit) => ({
    status: 200,
    body: new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(payload); },
      pull(controller) { controller.close(); },
      cancel,
    }),
    headers: new Map(Object.entries({
      'x-ms-version-id': versionId, 'content-type': 'video/mp4', 'content-length': String(bytes.length), ...overrides,
    })),
  }));
  const getStorageToken = jest.fn(async () => 'fixture-token');
  const authorizeCurrentLeaseAndSource = jest.fn(async () => {});
  const input = { artifact, manifest, manifestSha256: hash(JSON.stringify(manifest)), versionId, authorizeCurrentLeaseAndSource };
  const verify = (candidate = input, signal = new AbortController().signal) => verifyStudioIndexerBlobSource({
    storage, getStorageToken, fetcher: fetcher as unknown as typeof fetch,
  }, candidate, signal);
  return { verify, input, fetcher, authorizeCurrentLeaseAndSource, getStorageToken, cancel };
}

test('returns evidence only for the version read from the exact private address', async () => {
  const { verify, fetcher, authorizeCurrentLeaseAndSource } = fixture();
  await expect(verify()).resolves.toEqual({ kind: 'managed-blob', storage, revision: artifact.revision,
    byteLength: bytes.length, sha256: artifact.sha256, contentType: 'video/mp4', versionId });
  const [url, request] = fetcher.mock.calls[0]!;
  expect(url.href).toBe(`https://fixture.blob.core.windows.net/private-media/private/v1/studio/tenant/project/artifact/revision.mp4?versionid=${encodeURIComponent(versionId)}`);
  expect(request).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit' });
  expect(authorizeCurrentLeaseAndSource).toHaveBeenCalledTimes(2);
  const [before, after] = authorizeCurrentLeaseAndSource.mock.invocationCallOrder;
  const [read] = fetcher.mock.invocationCallOrder;
  expect(before).toBeLessThan(read!);
  expect(after).toBeGreaterThan(read!);
});

test('rejects a different returned version without using it as proof', async () => {
  const { verify, authorizeCurrentLeaseAndSource } = fixture({ 'x-ms-version-id': versionId.replace('1234567', '1234568') });
  await expect(verify()).rejects.toThrow('unavailable');
  expect(authorizeCurrentLeaseAndSource).toHaveBeenCalledTimes(1);
});

test('rejects corrupt content even with matching storage response headers', async () => {
  const { verify } = fixture({}, new TextEncoder().encode('0000ftyp0001'));
  await expect(verify()).rejects.toThrow('checksum mismatch');
});

test('rejects changed manifest evidence before obtaining storage credentials', async () => {
  const { verify, input, getStorageToken, fetcher } = fixture();
  await expect(verify({ ...input, manifestSha256: 'a'.repeat(64) })).rejects.toThrow('unavailable');
  expect(getStorageToken).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});

test('discards verified bytes if the lease or rights expire before proof can be returned', async () => {
  const { verify, authorizeCurrentLeaseAndSource } = fixture();
  authorizeCurrentLeaseAndSource.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Lease lost.'));
  await expect(verify()).rejects.toThrow('Lease lost.');
});

function preparation(existing = false) {
  const attemptId = crypto.randomUUID();
  const { input, fetcher: verifyFetch } = fixture();
  const canonicalVersion = versionId.replace('1234567', '1234566');
  const reply = (status: number, headers: Record<string, string>) => ({ status, headers: new Map(Object.entries(headers)) });
  const fetcher = jest.fn(async (url: URL, init: RequestInit) => {
    if (init.method === 'GET') return verifyFetch(url, init);
    if (init.method === 'HEAD' && url.pathname.endsWith('.mp4')) return existing
      ? reply(200, { 'x-ms-version-id': versionId })
      : reply(404, { 'x-ms-error-code': 'BlobNotFound' });
    if (init.method === 'HEAD' && url.pathname.startsWith('/canonical-media/')) return reply(200, {
      'x-ms-version-id': canonicalVersion, 'content-type': 'video/mp4', 'content-length': String(bytes.length),
    });
    if (init.method === 'PUT') return reply(201, { 'x-ms-version-id': versionId });
    throw new Error('Unexpected storage request.');
  });
  const getCanonicalReadToken = jest.fn(async () => 'canonical-read');
  const run = (canonicalContainer = 'canonical-media') => prepareStudioIndexerBlobSource({
    storage, canonicalContainer, getCanonicalReadToken, getStorageToken: async () => 'alias-token',
    fetcher: fetcher as unknown as typeof fetch,
  }, { ...input, attemptId }, new AbortController().signal);
  return { run, fetcher, input, canonicalVersion, getCanonicalReadToken, attemptId };
}

test('copies the pinned canonical range to a separate alias and verifies the conditional commit version', async () => {
  const { run, fetcher, canonicalVersion, attemptId } = preparation();
  await expect(run()).resolves.toMatchObject({ versionId, storage, sha256: artifact.sha256 });
  const [head, canonical, stage, commit, verify] = fetcher.mock.calls;
  expect(head?.[0].pathname).toMatch(/^\/private-media\/.*\.mp4$/);
  expect(canonical?.[0].pathname).toBe('/canonical-media/private/v1/studio/tenant/project/artifact/revision');
  expect(stage?.[0].searchParams.get('comp')).toBe('block');
  expect(Buffer.from(stage?.[0].searchParams.get('blockid') ?? '', 'base64').toString()).toBe(`${attemptId}:0000`);
  expect(stage?.[1].headers).toMatchObject({
    Authorization: 'Bearer alias-token', 'x-ms-copy-source-authorization': 'Bearer canonical-read',
    'x-ms-copy-source': `${canonical?.[0].href}?versionid=${encodeURIComponent(canonicalVersion)}`,
    'x-ms-source-range': `bytes=0-${bytes.length - 1}`,
  });
  expect(commit?.[0].searchParams.get('comp')).toBe('blocklist');
  expect(commit?.[1].headers).toMatchObject({ 'If-None-Match': '*', 'x-ms-blob-content-type': 'video/mp4' });
  expect(commit?.[1].body).toContain(`<Uncommitted>${stage?.[0].searchParams.get('blockid')}</Uncommitted>`);
  expect(verify?.[0].searchParams.get('versionid')).toBe(versionId);
});

test('reconciles an existing alias by reading and verifying its pinned version without writing', async () => {
  const { run, fetcher, getCanonicalReadToken } = preparation(true);
  await expect(run()).resolves.toMatchObject({ versionId });
  expect(fetcher.mock.calls.map(([, init]) => init.method)).toEqual(['HEAD', 'GET']);
  expect(getCanonicalReadToken).not.toHaveBeenCalled();
});

test('does not commit staged blocks after the preparation lease is lost', async () => {
  const { run, fetcher, input } = preparation();
  input.authorizeCurrentLeaseAndSource.mockImplementation(async () => {
    if (fetcher.mock.calls.length === 3) throw new Error('Lease lost.');
  });
  await expect(run()).rejects.toThrow('Lease lost.');
  expect(fetcher.mock.calls.map(([url]) => url.searchParams.get('comp'))).toEqual([null, null, 'block']);
});

test('rejects a shared canonical and alias container before accessing storage', async () => {
  const { run, fetcher } = preparation();
  await expect(run(storage.container)).rejects.toThrow('unavailable');
  expect(fetcher).not.toHaveBeenCalled();
});

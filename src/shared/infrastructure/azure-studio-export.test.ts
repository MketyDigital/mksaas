/** @jest-environment node */
import { createHash } from 'node:crypto';

import { createAzureStudioExportSink, verifyAzureStudioExport } from './azure-studio-export';

const versionId = '2026-12-27T11:32:09.1234567Z';
const bytes = Buffer.from('0000ftypfixture');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const manifest = { version: 2, contentType: 'video/mp4', byteLength: bytes.length, sha256, chunkSha256: [sha256] };
const signal = new AbortController().signal;

function fixture() {
  const revision = { product: 'studio' as const, tenantId: crypto.randomUUID(), projectId: crypto.randomUUID(),
    artifactId: crypto.randomUUID(), revisionId: crypto.randomUUID() };
  const authorize = jest.fn(async (_signal: AbortSignal) => {});
  const target = { revision, authorize, attemptId: crypto.randomUUID(), maxBytes: bytes.length };
  const headers = { 'x-ms-version-id': versionId, 'content-type': 'video/mp4', 'content-length': String(bytes.length),
    'x-ms-meta-mketyattempt': target.attemptId };
  const fetcher = jest.fn(async (_url: URL, request: RequestInit) => request.method === 'GET'
    ? new Response(new Uint8Array(bytes), { headers })
    : new Response(null, { status: request.method === 'HEAD' ? 200 : 201, headers }));
  const config = { account: 'fixture', container: 'private-media', fetcher: fetcher as unknown as typeof fetch,
    getWriteToken: async () => 'scoped-write', getReadToken: async () => 'scoped-read' };
  return { target, config, fetcher, sink: createAzureStudioExportSink(config, target) };
}

it('conditionally commits only the exact attempt blocks and verifies the pinned private version', async () => {
  const { target, config, fetcher, sink } = fixture();
  await expect(sink.stageBlock({ index: 1, bytes, sha256 }, signal)).rejects.toThrow('unavailable');
  await sink.stageBlock({ index: 0, bytes, sha256 }, signal);
  await expect(sink.commit({ ...manifest, chunkSha256: ['0'.repeat(64)] }, signal)).rejects.toThrow('unavailable');
  await expect(sink.commit({ ...manifest, sha256: '0'.repeat(64) }, signal)).rejects.toThrow('unavailable');
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [stage] = fetcher.mock.calls[0]!;
  const blockId = stage.searchParams.get('blockid')!;
  expect(Buffer.from(blockId, 'base64').toString()).toBe(`${target.attemptId}:0000`);
  await expect(sink.commit(manifest, signal)).resolves.toBe(versionId);
  const [commit, request] = fetcher.mock.calls[1]!;
  expect(commit.searchParams.get('comp')).toBe('blocklist');
  expect(new Headers(request.headers).get('if-none-match')).toBe('*');
  expect(new Headers(request.headers).get('x-ms-meta-mketyattempt')).toBe(target.attemptId);
  expect(request.body).toBe(`<BlockList><Uncommitted>${blockId}</Uncommitted></BlockList>`);
  await expect(verifyAzureStudioExport(config, { ...target, versionId, manifest }, signal))
    .resolves.toEqual({ revision: target.revision, versionId, manifest });
  const [read, readRequest] = fetcher.mock.calls[2]!;
  expect(read.searchParams.toString()).toBe(new URLSearchParams({ versionid: versionId }).toString());
  expect(new Headers(readRequest.headers).get('authorization')).toBe('Bearer scoped-read');
});

it('never replays an ambiguous commit and rejects a corrupt or unapproved read-back', async () => {
  const { target, config, fetcher, sink } = fixture();
  await sink.stageBlock({ index: 0, bytes, sha256 }, signal);
  fetcher.mockRejectedValueOnce(new Error('Write outcome unknown'));
  await expect(sink.commit(manifest, signal)).rejects.toThrow('Write outcome unknown');
  await expect(sink.commit(manifest, signal)).rejects.toThrow('unavailable');
  expect(fetcher).toHaveBeenCalledTimes(2);
  await expect(verifyAzureStudioExport(config, { ...target, manifest: { ...manifest, sha256: '0'.repeat(64) }, versionId }, signal))
    .rejects.toThrow();
  target.authorize.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('revoked'));
  await expect(verifyAzureStudioExport(config, { ...target, manifest, versionId }, signal)).rejects.toThrow('revoked');
});

it('recovers a lost commit response only from the exact attempt and fully verified version', async () => {
  const { target, config, fetcher } = fixture();
  await expect(verifyAzureStudioExport(config, { ...target, attemptId: crypto.randomUUID(), manifest }, signal))
    .rejects.toThrow('unavailable');
  expect(fetcher).toHaveBeenCalledTimes(1);
  await expect(verifyAzureStudioExport(config, { ...target, manifest }, signal))
    .resolves.toEqual({ revision: target.revision, versionId, manifest });
  expect(fetcher.mock.calls.map(([url, request]) => [request.method, url.searchParams.get('versionid')]))
    .toEqual([['HEAD', null], ['HEAD', null], ['GET', versionId]]);
});

it('does not stage a block if the lease is lost while getting the token', async () => {
  const { target, config, fetcher } = fixture();
  const sink = createAzureStudioExportSink({ ...config, async getWriteToken() {
    target.authorize.mockRejectedValue(new Error('lease lost'));
    return 'scoped-write';
  } }, target);
  await expect(sink.stageBlock({ index: 0, bytes, sha256 }, signal)).rejects.toThrow('lease lost');
  expect(fetcher).not.toHaveBeenCalled();
});

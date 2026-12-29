/** @jest-environment node */
import { createHash } from 'node:crypto';

import { cleanupAzureStudioStaging } from './azure-studio-staging-cleanup';
import { readAzureStudioVerifiedRange, streamStudioVerifiedMedia, studioVerifiedRange } from './studio-verified-range';

it('streams across a block boundary only as the consumer reads', async () => {
  const read = jest.fn(async (range: NonNullable<ReturnType<typeof studioVerifiedRange>>) =>
    new Uint8Array(range.end - range.start + 1).fill(range.blockIndex + 1).buffer);
  const authorize = jest.fn(async () => {});
  const reader = streamStudioVerifiedMedia({ start: 7_999_999, end: 8_000_001, byteLength: 8_000_003,
    read, authorize, signal: new AbortController().signal }).getReader();
  expect(await reader.read()).toEqual({ value: new Uint8Array([1]), done: false });
  expect(read).toHaveBeenCalledTimes(1);
  expect(await reader.read()).toEqual({ value: new Uint8Array([2, 2]), done: false });
  expect(await reader.read()).toEqual({ value: undefined, done: true });
  expect(authorize).toHaveBeenCalledTimes(4);
});

it('never delivers a fetched block if access is revoked during the fetch', async () => {
  const authorize = jest.fn<Promise<void>, []>().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('revoked'));
  const read = jest.fn(async () => new Uint8Array([1]).buffer);
  const reader = streamStudioVerifiedMedia({ start: 0, end: 0, byteLength: 1,
    read, authorize, signal: new AbortController().signal }).getReader();
  await expect(reader.read()).rejects.toThrow('Studio download interrupted');
  expect(read).toHaveBeenCalledTimes(1);
});

it('aborts an in-flight block when the reader cancels', async () => {
  let started!: (signal: AbortSignal) => void;
  const reading = new Promise<AbortSignal>(resolve => { started = resolve; });
  const read = async (_range: NonNullable<ReturnType<typeof studioVerifiedRange>>, signal: AbortSignal) => {
    started(signal);
    return new Promise<ArrayBuffer>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  };
  const reader = streamStudioVerifiedMedia({ start: 0, end: 0, byteLength: 1,
    read, authorize: async () => {}, signal: new AbortController().signal }).getReader();
  const pending = reader.read();
  const signal = await reading;
  await reader.cancel();
  expect(signal.aborted).toBe(true);
  await expect(pending).resolves.toMatchObject({ done: true });
});

it('bounds open-ended, suffix and cross-block requests without 32-bit overflow', () => {
  expect(studioVerifiedRange('bytes=29992000000-', 30_000_000_000)).toMatchObject({ start: 29_992_000_000, end: 29_999_999_999, blockIndex: 3749 });
  expect(studioVerifiedRange('bytes=-3', 30_000_000_000)).toMatchObject({ start: 29_999_999_997, end: 29_999_999_999 });
  expect(studioVerifiedRange('bytes=7999999-9000000', 30_000_000_000)).toMatchObject({ start: 7_999_999, end: 7_999_999 });
  expect(studioVerifiedRange('bytes=0-1,3-4', 10)).toBeNull();
  expect(studioVerifiedRange('bytes=10-', 10)).toBeNull();
});

it('checks the entire aligned block before serving a subset and rejects corrupt data', async () => {
  const raw = new Uint8Array([1, 2, 3, 4]);
  const digest = createHash('sha256').update(raw).digest('hex');
  const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
  const response = (bytes: Uint8Array<ArrayBuffer>) => new Response(bytes, { status: 206, headers: { 'content-range': 'bytes 0-3/4', 'content-length': '4' } });
  fetcher.mockResolvedValueOnce(response(raw)).mockResolvedValueOnce(response(new Uint8Array([0, 2, 3, 4])));
  const config = { account: 'fixture', container: 'media', artifact: { storage: 'azure-blob' as const,
    contentType: 'video/mp4', byteLength: 4, sha256: digest,
    revision: { product: 'studio' as const, tenantId: 'tenant', projectId: 'project', artifactId: 'artifact', revisionId: 'revision' } },
    manifest: { version: 2 as const, contentType: 'video/mp4' as const, byteLength: 4, sha256: digest, chunkSha256: [digest] },
    range: studioVerifiedRange('bytes=1-2', 4)!, getStorageToken: async () => 'token', fetcher };
  const signal = new AbortController().signal;
  expect(new Uint8Array(await readAzureStudioVerifiedRange(config, signal))).toEqual(new Uint8Array([2, 3]));
  await expect(readAzureStudioVerifiedRange(config, signal)).rejects.toThrow('checksum');
});

it('does not infer cleanup from a missing committed object or a missing container', async () => {
  const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
  const absent = () => new Response(null, { status: 404, headers: { 'x-ms-error-code': 'BlobNotFound' } });
  const config = { account: 'fixture', stagingContainer: 'staging', artifactContainer: 'media',
    tenantId: crypto.randomUUID(), sessionId: crypto.randomUUID(), getStorageToken: async () => 'token', fetcher };
  const signal = new AbortController().signal;
  fetcher.mockResolvedValueOnce(absent()).mockResolvedValueOnce(new Response('<BlockList/>'));
  await expect(cleanupAzureStudioStaging(config, signal)).rejects.toThrow('still present');
  fetcher.mockResolvedValueOnce(new Response(null, { status: 202 })).mockResolvedValueOnce(absent());
  await expect(cleanupAzureStudioStaging(config, signal)).resolves.toBeUndefined();
  expect(String(fetcher.mock.calls[3]?.[0])).toContain('blocklisttype=all');
  fetcher.mockResolvedValueOnce(new Response(null, { status: 404, headers: { 'x-ms-error-code': 'ContainerNotFound' } }));
  await expect(cleanupAzureStudioStaging(config, signal)).rejects.toThrow('unavailable');
  await expect(cleanupAzureStudioStaging({ ...config, stagingContainer: 'media' }, signal)).rejects.toThrow('unavailable');
});

/** @jest-environment node */
import { createHash } from 'node:crypto';

import { buildStudioLargeMediaManifest } from './studio-large-media-manifest';
import {
  assertStudioLargeMediaAllowance, parseStudioLargeMediaManifest, STUDIO_MEDIA_PLAN_BYTES,
  STUDIO_V2_BLOCK_BYTES, STUDIO_V2_MAX_BLOCKS, studioLargeMediaBlock, studioLargeMediaManifest,
} from '@/shared/infrastructure/studio-large-media-plan';

it('represents 30 GB using bounded blocks and checks exact bigint quotas', () => {
  const length = STUDIO_MEDIA_PLAN_BYTES.enterprise;
  expect(STUDIO_V2_MAX_BLOCKS).toBe(3750);
  expect(studioLargeMediaBlock(length, 3749)).toEqual({ offset: 29_992_000_000, length: 8_000_000 });
  expect(() => studioLargeMediaBlock(length, 3750)).toThrow();
  expect(() => studioLargeMediaBlock(length + 1, 0)).toThrow();
  const manifest = studioLargeMediaManifest.parse({
    version: 2, contentType: 'video/mp4', byteLength: length,
    sha256: 'a'.repeat(64), chunkSha256: Array.from({ length: 3750 }, () => 'b'.repeat(64)),
  });
  expect(parseStudioLargeMediaManifest(new TextEncoder().encode(JSON.stringify(manifest)))).toEqual(manifest);
  const allowance = { maxFileBytes: length, totalBytes: 60_000_000_000n, maxFiles: 2 };
  expect(() => assertStudioLargeMediaAllowance(manifest, allowance, { bytes: 30_000_000_000n, files: 1n })).not.toThrow();
  expect(() => assertStudioLargeMediaAllowance(manifest, allowance, { bytes: 30_000_000_001n, files: 1n })).toThrow();
  expect(() => assertStudioLargeMediaAllowance(manifest, allowance, { bytes: 0n, files: 2n })).toThrow();
  expect(() => studioLargeMediaManifest.parse({ ...manifest, chunkSha256: [] })).toThrow();
  expect(() => parseStudioLargeMediaManifest(new Uint8Array(260_001))).toThrow();
});

it('hashes bounded slices and computes the actual full-file digest', async () => {
  const raw = new Uint8Array(STUDIO_V2_BLOCK_BYTES + 3);
  raw.set([1, 2, 3], STUDIO_V2_BLOCK_BYTES);
  const file = new File([raw], 'video.mp4', { type: 'video/mp4' });
  const slice = jest.fn(file.slice.bind(file));
  const progress = jest.fn();
  const result = await buildStudioLargeMediaManifest({ size: file.size, type: file.type, slice }, new AbortController().signal, progress);
  expect(slice.mock.calls).toEqual([[0, STUDIO_V2_BLOCK_BYTES], [STUDIO_V2_BLOCK_BYTES, raw.length]]);
  expect(result.sha256).toBe(createHash('sha256').update(raw).digest('hex'));
  expect(result.chunkSha256[1]).toBe(createHash('sha256').update(raw.subarray(STUDIO_V2_BLOCK_BYTES)).digest('hex'));
  expect(progress).toHaveBeenLastCalledWith(raw.length, raw.length);
  const abort = new AbortController();
  abort.abort();
  await expect(buildStudioLargeMediaManifest(file, abort.signal)).rejects.toThrow();
});

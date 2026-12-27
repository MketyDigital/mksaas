/** @jest-environment node */
import { createHash } from 'node:crypto';

import { STUDIO_V2_BLOCK_BYTES, type StudioLargeMediaManifest } from '@/shared/infrastructure/studio-large-media-plan';

import { uploadStudioDirect, type StudioDirectBlockTransport } from './studio-direct-block-upload';

it('resumes missing verified blocks and reports staged only after commit', async () => {
  const bytes = new Uint8Array(STUDIO_V2_BLOCK_BYTES + 1);
  bytes[bytes.length - 1] = 7;
  const hash = (part: Uint8Array) => createHash('sha256').update(part).digest('hex');
  const file = new File([bytes], 'fixture.mp4', { type: 'video/mp4' });
  const manifest: StudioLargeMediaManifest = { version: 2, contentType: 'video/mp4',
    byteLength: bytes.length, sha256: hash(bytes),
    chunkSha256: [hash(bytes.subarray(0, STUDIO_V2_BLOCK_BYTES)), hash(bytes.subarray(STUDIO_V2_BLOCK_BYTES))] };
  const calls: string[] = [];
  const transport: StudioDirectBlockTransport = {
    async stage(_grant, index, block) { calls.push('stage:' + index); expect(hash(block)).toBe(manifest.chunkSha256[index]); },
    async commit(_grant, count) { calls.push('commit:' + count); },
  };
  const grant = { provider: 'fixture', sessionId: crypto.randomUUID(), url: 'https://example.com/staging',
    expiresAt: new Date().toISOString() };
  const result = await uploadStudioDirect({ file, manifest, grant, transport, completed: [0, -1, 9000],
    signal: new AbortController().signal });
  expect(calls).toEqual(['stage:1', 'commit:2']);
  expect(result.status).toBe('staged');
  bytes[bytes.length - 1] = 8;
  await expect(uploadStudioDirect({ file: new File([bytes], 'changed.mp4', { type: 'video/mp4' }),
    manifest, grant, transport, signal: new AbortController().signal })).rejects.toThrow('changed');
});

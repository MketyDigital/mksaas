/** @jest-environment node */
import { createHash } from 'node:crypto';

import { signStudioStagingGrant } from './azure-studio-direct-upload';
import { STUDIO_V2_BLOCK_BYTES, studioLargeMediaManifest } from './studio-large-media-plan';
import { assertAzureStudioGrant, studioDirectBlockId } from './studio-direct-upload';
import { verifyStudioStagedStream } from './studio-staged-verification';

const tenant = '00000000-0000-4000-8000-000000000001';
const session = '00000000-0000-4000-8000-000000000002';
const now = Date.parse('2026-12-27T10:00:00Z');

it('signs only one write-only staging blob using the documented Azure string to sign', () => {
  const grant = signStudioStagingGrant({ account: 'testaccount', container: 'staging', tenantId: tenant,
    sessionId: session, expiresAt: '2026-12-27T10:10:00Z', now,
    key: { oid: tenant, tid: session, start: '2026-12-27T09:55:00Z', expiry: '2026-12-27T10:20:00Z',
      service: 'b', version: '2023-11-03', value: Buffer.alloc(32).toString('base64') } });
  const url = new URL(grant.url);
  expect(url.searchParams.get('sig')).toBe('9ANUtPpx6m6yWcfJ+D1yOO1Ohs+d95qI+HMYUSEXFew=');
  expect(url.pathname).toBe('/staging/studio-v2/' + tenant + '/' + session);
  expect(assertAzureStudioGrant(grant, now).sessionId).toBe(session);
  url.searchParams.set('sp', 'rw');
  expect(() => assertAzureStudioGrant({ ...grant, url: url.toString() }, now)).toThrow();
  expect(() => assertAzureStudioGrant(grant, now + 600_000)).toThrow();
  expect(() => studioDirectBlockId(3750)).toThrow();
  expect(studioDirectBlockId(0).length).toBe(studioDirectBlockId(3749).length);
});

it('verifies streamed blocks across arbitrary read boundaries and rejects corruption', async () => {
  const bytes = new Uint8Array(STUDIO_V2_BLOCK_BYTES + 5);
  bytes.set(new TextEncoder().encode('0000ftyp0000'));
  const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
  const manifest = studioLargeMediaManifest.parse({ version: 2, contentType: 'video/mp4',
    byteLength: bytes.length, sha256: digest(bytes),
    chunkSha256: [digest(bytes.subarray(0, STUDIO_V2_BLOCK_BYTES)), digest(bytes.subarray(STUDIO_V2_BLOCK_BYTES))] });
  const stream = () => new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(bytes.subarray(0, 3));
    controller.enqueue(bytes.subarray(3, STUDIO_V2_BLOCK_BYTES - 1));
    controller.enqueue(bytes.subarray(STUDIO_V2_BLOCK_BYTES - 1));
    controller.close();
  } });
  const signal = new AbortController().signal;
  await expect(verifyStudioStagedStream(stream(), bytes.length, manifest, signal)).resolves.toBeUndefined();
  bytes[STUDIO_V2_BLOCK_BYTES] = 1;
  await expect(verifyStudioStagedStream(stream(), bytes.length, manifest, signal)).rejects.toThrow('checksum');
  await expect(verifyStudioStagedStream(stream(), bytes.length - 1, manifest, signal)).rejects.toThrow('size');
});

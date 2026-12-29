import { createHash } from 'node:crypto';

import { STUDIO_V2_BLOCK_BYTES, studioLargeMediaManifest, type StudioLargeMediaManifest } from './studio-large-media-plan';

/** Verify a streamed, immutable read of staging data. Stream chunk boundaries
 * may differ from upload block boundaries. Memory stays independent of file size. */
export async function verifyStudioStagedStream(
  body: ReadableStream<Uint8Array>, contentLength: number, raw: StudioLargeMediaManifest, signal: AbortSignal,
) {
  const manifest = studioLargeMediaManifest.parse(raw);
  if (contentLength !== manifest.byteLength) {
    await body.cancel().catch(() => {});
    throw new Error('Staged media size mismatch.');
  }
  const reader = body.getReader();
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  const full = createHash('sha256');
  let block = createHash('sha256');
  let total = 0;
  let blockBytes = 0;
  let index = 0;
  const prefix = new Uint8Array(12);
  try {
    while (true) {
      signal.throwIfAborted();
      const part = await reader.read();
      signal.throwIfAborted();
      if (part.done) break;
      const bytes = part.value;
      if (total + bytes.byteLength > manifest.byteLength) throw new Error('Staged media size mismatch.');
      if (total < prefix.length) prefix.set(bytes.subarray(0, prefix.length - total), total);
      full.update(bytes);
      let offset = 0;
      while (offset < bytes.byteLength) {
        const length = Math.min(STUDIO_V2_BLOCK_BYTES - blockBytes, bytes.byteLength - offset);
        block.update(bytes.subarray(offset, offset + length));
        blockBytes += length;
        offset += length;
        if (blockBytes === STUDIO_V2_BLOCK_BYTES || total + offset === manifest.byteLength) {
          if (block.digest('hex') !== manifest.chunkSha256[index++]) throw new Error('Staged block checksum mismatch.');
          block = createHash('sha256');
          blockBytes = 0;
        }
      }
      total += bytes.byteLength;
    }
    if (total !== manifest.byteLength || index !== manifest.chunkSha256.length ||
        total < 12 || new TextDecoder().decode(prefix.subarray(4, 8)) !== 'ftyp' ||
        full.digest('hex') !== manifest.sha256) throw new Error('Staged media verification failed.');
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

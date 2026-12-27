import { createHash } from 'node:crypto';

import { studioLargeMediaManifest, STUDIO_V2_BLOCK_BYTES, type StudioLargeMediaManifest } from './studio-large-media-plan';

/** Read at most one upload block into memory. The callback receives only
 * checksum-verified blocks. The caller must defer final commit until this
 * function returns successfully, including the whole-file digest check. */
export async function consumeVerifiedStudioBlocks(
  body: ReadableStream<Uint8Array>, raw: StudioLargeMediaManifest, signal: AbortSignal,
  consume: (index: number, bytes: Uint8Array<ArrayBuffer>) => Promise<void>,
) {
  const manifest = studioLargeMediaManifest.parse(raw);
  const reader = body.getReader();
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  const full = createHash('sha256');
  let total = 0, index = 0, filled = 0;
  let block = new Uint8Array(Math.min(STUDIO_V2_BLOCK_BYTES, manifest.byteLength));
  try {
    while (true) {
      signal.throwIfAborted();
      const part = await reader.read();
      signal.throwIfAborted();
      if (part.done) break;
      if (total + part.value.byteLength > manifest.byteLength) throw new Error('Staged media size mismatch.');
      full.update(part.value);
      let offset = 0;
      while (offset < part.value.byteLength) {
        const length = Math.min(block.length - filled, part.value.byteLength - offset);
        block.set(part.value.subarray(offset, offset + length), filled);
        filled += length;
        offset += length;
        if (filled === block.length) {
          if (createHash('sha256').update(block).digest('hex') !== manifest.chunkSha256[index]) {
            throw new Error('Staged block checksum mismatch.');
          }
          await consume(index++, block);
          signal.throwIfAborted();
          filled = 0;
          const remaining = manifest.byteLength - total - offset;
          if (remaining > 0) block = new Uint8Array(Math.min(STUDIO_V2_BLOCK_BYTES, remaining));
        }
      }
      total += part.value.byteLength;
    }
    if (total !== manifest.byteLength || filled !== 0 || index !== manifest.chunkSha256.length ||
        full.digest('hex') !== manifest.sha256) throw new Error('Staged media verification failed.');
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

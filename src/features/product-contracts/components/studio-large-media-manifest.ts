import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

import {
  STUDIO_MEDIA_PLAN_BYTES, STUDIO_V2_BLOCK_BYTES, studioLargeMediaBlock, studioLargeMediaManifest,
  type StudioLargeMediaManifest,
} from '@/shared/infrastructure/studio-large-media-plan';

/** At most one block in memory. The whole-file hash is over the original
 * ordered bytes, not a hash of the block hashes. No storage grant is issued. */
export async function buildStudioLargeMediaManifest(
  file: Pick<File, 'size' | 'type' | 'slice'>,
  signal: AbortSignal,
  onProgress?: (hashedBytes: number, totalBytes: number) => void,
): Promise<StudioLargeMediaManifest> {
  if (file.type !== 'video/mp4' || !Number.isSafeInteger(file.size) ||
      file.size < 1 || file.size > STUDIO_MEDIA_PLAN_BYTES.enterprise) {
    throw new Error('Invalid large media file.');
  }
  const full = sha256.create();
  const chunkSha256: string[] = [];
  for (let index = 0; index < Math.ceil(file.size / STUDIO_V2_BLOCK_BYTES); index++) {
    signal.throwIfAborted();
    const { offset, length } = studioLargeMediaBlock(file.size, index);
    const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
    signal.throwIfAborted();
    if (bytes.byteLength !== length) throw new Error('Media file changed.');
    full.update(bytes);
    chunkSha256.push(bytesToHex(sha256(bytes)));
    onProgress?.(offset + length, file.size);
  }
  signal.throwIfAborted();
  return studioLargeMediaManifest.parse({
    version: 2, contentType: 'video/mp4', byteLength: file.size,
    sha256: bytesToHex(full.digest()), chunkSha256,
  });
}

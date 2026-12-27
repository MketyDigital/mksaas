import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

import {
  STUDIO_EXPORT_PLAN_BYTES,
  studioLargeMediaBlock,
  type StudioLargeMediaManifest,
} from '../infrastructure/studio-large-media-plan';

export type StudioExportBlockStager = (block: {
  index: number;
  bytes: Uint8Array;
  sha256: string;
}, signal: AbortSignal) => Promise<void>;

/** The sink may stage private blocks for this attempt, but must not publish them. */
export async function stageStudioExportFile(input: {
  path: string;
  maxBytes: number;
  authorize(signal: AbortSignal): Promise<void>;
  stageBlock: StudioExportBlockStager;
  signal: AbortSignal;
}): Promise<StudioLargeMediaManifest> {
  const { signal } = input;
  if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes < 1 || input.maxBytes > STUDIO_EXPORT_PLAN_BYTES) {
    throw new Error('Invalid Studio export byte limit.');
  }
  signal.throwIfAborted();
  await input.authorize(signal);
  signal.throwIfAborted();
  const file = await open(input.path, 'r');
  try {
    const initial = await file.stat({ bigint: true });
    if (!initial.isFile() || initial.size < 1n || initial.size > BigInt(input.maxBytes)) {
      throw new Error('Studio export exceeds its byte reservation or is empty.');
    }
    const byteLength = Number(initial.size);
    const fullHash = createHash('sha256');
    const chunkSha256: string[] = [];
    for (let index = 0, offset = 0; offset < byteLength; index++) {
      signal.throwIfAborted();
      await input.authorize(signal);
      signal.throwIfAborted();
      const block = studioLargeMediaBlock(byteLength, index);
      const bytes = Buffer.alloc(block.length);
      for (let filled = 0; filled < bytes.length;) {
        signal.throwIfAborted();
        const { bytesRead } = await file.read(bytes, filled, bytes.length - filled, block.offset + filled);
        if (!bytesRead) throw new Error('Studio export changed while staging.');
        filled += bytesRead;
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      fullHash.update(bytes);
      await input.authorize(signal);
      signal.throwIfAborted();
      await input.stageBlock({ index, bytes, sha256 }, signal);
      chunkSha256.push(sha256);
      offset += block.length;
    }
    const final = await file.stat({ bigint: true });
    if (final.size !== initial.size || final.mtimeNs !== initial.mtimeNs || final.ctimeNs !== initial.ctimeNs) {
      throw new Error('Studio export changed while staging.');
    }
    signal.throwIfAborted();
    await input.authorize(signal);
    signal.throwIfAborted();
    return { version: 2, contentType: 'video/mp4', byteLength, sha256: fullHash.digest('hex'), chunkSha256 };
  } finally {
    await file.close();
  }
}

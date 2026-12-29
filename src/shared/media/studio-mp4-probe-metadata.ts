import { STUDIO_MEDIA_PLAN_BYTES, STUDIO_V2_BLOCK_BYTES, studioLargeMediaBlock } from '@/shared/infrastructure/studio-large-media-plan';

const MAX_BOXES = 24;
const MAX_BLOCK_READS = 8;
const ancillaryBoxes = new Set(['free', 'skip', 'wide', 'uuid', 'pdin']);
const unavailable = () => new Error('Studio MP4 metadata unavailable.');

/** Read the original metadata boxes from a verified V2 block reader, without
 * reading sample payloads except where they share an aligned metadata block.
 * This is not a duration probe: box contents still need trusted inspection. */
export async function readStudioMp4ProbeMetadata(input: {
  byteLength: number;
  readVerifiedBlock(index: number, signal: AbortSignal): Promise<Uint8Array>;
  signal: AbortSignal;
}) {
  const { byteLength } = input;
  if (!Number.isSafeInteger(byteLength) || byteLength < 24 || byteLength > STUDIO_MEDIA_PLAN_BYTES.enterprise) throw unavailable();
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(60_000)]);
  let reads = 0;
  const cache = new Map<number, Uint8Array>();

  async function read(offset: number, length: number) {
    signal.throwIfAborted();
    if (offset < 0 || length < 1 || offset + length > byteLength || length > STUDIO_V2_BLOCK_BYTES) throw unavailable();
    const result = new Uint8Array(length);
    for (let written = 0; written < length;) {
      const index = Math.floor((offset + written) / STUDIO_V2_BLOCK_BYTES);
      const block = studioLargeMediaBlock(byteLength, index);
      let bytes = cache.get(index);
      if (!bytes) {
        if (++reads > MAX_BLOCK_READS) throw unavailable();
        if (cache.size === 2) cache.delete(cache.keys().next().value!);
        bytes = await input.readVerifiedBlock(index, signal);
        signal.throwIfAborted();
        if (bytes.byteLength !== block.length) throw unavailable();
        cache.set(index, bytes);
      }
      const start = offset + written - block.offset;
      const count = Math.min(length - written, block.length - start);
      result.set(bytes.subarray(start, start + count), written);
      written += count;
    }
    return result;
  }

  let ftyp: Uint8Array | undefined;
  let moov: Uint8Array | undefined;
  let hasSamples = false;
  for (let offset = 0, boxes = 0; offset < byteLength; boxes++) {
    if (boxes >= MAX_BOXES) throw unavailable();
    const bytes = await read(offset, 8);
    const header = new DataView(bytes.buffer);
    const type = String.fromCharCode(...bytes.subarray(4));
    const size32 = header.getUint32(0);
    const headerLength = size32 === 1 ? 16 : 8;
    const size = size32 === 1 ? new DataView((await read(offset + 8, 8)).buffer).getBigUint64(0) :
      BigInt(size32 === 0 ? byteLength - offset : size32);
    if (size < BigInt(headerLength + (type === 'uuid' ? 16 : 0)) || size > BigInt(byteLength - offset)) throw unavailable();
    const length = Number(size);
    if (boxes === 0 && type !== 'ftyp') throw unavailable();
    if (type === 'ftyp') {
      if (ftyp || length < headerLength + 8 || length > 4_096) throw unavailable();
      ftyp = await read(offset, length);
    } else if (type === 'moov') {
      if (moov || length <= headerLength || length > STUDIO_V2_BLOCK_BYTES) throw unavailable();
      moov = await read(offset, length);
    } else if (type === 'mdat') {
      hasSamples ||= length > headerLength;
    } else if (!ancillaryBoxes.has(type)) {
      throw unavailable();
    }
    offset += length;
  }
  if (!ftyp || !moov || !hasSamples) throw unavailable();
  return { ftyp, moov };
}

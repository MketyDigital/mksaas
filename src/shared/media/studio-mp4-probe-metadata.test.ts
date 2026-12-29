/** @jest-environment node */
import { STUDIO_V2_BLOCK_BYTES, studioLargeMediaBlock } from '@/shared/infrastructure/studio-large-media-plan';

import { readStudioMp4ProbeMetadata } from './studio-mp4-probe-metadata';

function box(type: string, size: number, extended = false) {
  const bytes = Buffer.alloc(extended ? 16 : 8);
  bytes.writeUInt32BE(extended ? 1 : size);
  bytes.write(type, 4, 4, 'ascii');
  if (extended) bytes.writeBigUInt64BE(BigInt(size), 8);
  return bytes;
}

const ftyp = Buffer.concat([box('ftyp', 16), Buffer.from('isom\0\0\0\0')]);
const moov = Buffer.concat([box('moov', 16), box('free', 8)]);

function sparseFixture(byteLength: number, segments: [number, Buffer][]) {
  const readVerifiedBlock = jest.fn(async (index: number) => {
    const { offset, length } = studioLargeMediaBlock(byteLength, index);
    const block = Buffer.alloc(length);
    for (const [start, bytes] of segments) {
      const from = Math.max(start, offset);
      const until = Math.min(start + bytes.length, offset + length);
      if (from < until) bytes.copy(block, from - offset, from - start, until - start);
    }
    return block;
  });
  return { byteLength, readVerifiedBlock, signal: new AbortController().signal };
}

it('jumps across a multi-GB mdat and reads a moov header spanning verified blocks', async () => {
  const tail = STUDIO_V2_BLOCK_BYTES * 3_749 - 4;
  const fixture = sparseFixture(tail + moov.length, [[0, ftyp], [ftyp.length, box('mdat', tail - ftyp.length, true)], [tail, moov]]);
  await expect(readStudioMp4ProbeMetadata(fixture)).resolves.toEqual({ ftyp: Uint8Array.from(ftyp), moov: Uint8Array.from(moov) });
  expect(fixture.readVerifiedBlock.mock.calls.map(([index]) => index)).toEqual([0, 3_748, 3_749]);
});

it('reads fast-start metadata without scanning the media payload', async () => {
  const fixture = sparseFixture(5_000_000_000, [[0, ftyp], [ftyp.length, moov], [ftyp.length + moov.length, box('mdat', 0)]]);
  await expect(readStudioMp4ProbeMetadata(fixture)).resolves.toHaveProperty('moov', Uint8Array.from(moov));
  expect(fixture.readVerifiedBlock).toHaveBeenCalledTimes(1);
});

it.each(['moof', 'duplicate moov', 'out-of-bounds box'])('rejects %s rather than issuing metadata', async (kind) => {
  const suffix = kind === 'duplicate moov' ? moov : kind === 'moof' ? box('moof', 8) : box('free', 100);
  const bytes = Buffer.concat([ftyp, moov, box('mdat', 9), Buffer.of(42), suffix]);
  await expect(readStudioMp4ProbeMetadata(sparseFixture(bytes.length, [[0, bytes]]))).rejects.toThrow('MP4 metadata unavailable');
});

it('stops an adversarial box layout at the fixed verified read budget', async () => {
  const size = STUDIO_V2_BLOCK_BYTES;
  const fixture = sparseFixture(size * 10, [[0, ftyp], [ftyp.length, box('free', size - ftyp.length)],
    ...Array.from({ length: 9 }, (_, i): [number, Buffer] => [(i + 1) * size, box('free', size)])]);
  await expect(readStudioMp4ProbeMetadata(fixture)).rejects.toThrow('MP4 metadata unavailable');
  expect(fixture.readVerifiedBlock).toHaveBeenCalledTimes(8);
});

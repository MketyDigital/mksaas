/** @jest-environment node */
import { STUDIO_V2_BLOCK_BYTES, studioLargeMediaBlock } from '@/shared/infrastructure/studio-large-media-plan';

import { withStudioSeekableProbe } from './studio-seekable-probe';

it('serves only the requested verified bytes at original offsets and closes its listener', async () => {
  const byteLength = 5_000_000_003;
  const readVerifiedBlock = jest.fn(async (index: number) =>
    new Uint8Array(studioLargeMediaBlock(byteLength, index).length).fill(0x41 + index % 2));
  const url = await withStudioSeekableProbe({ byteLength, readVerifiedBlock, signal: AbortSignal.timeout(5000) }, async (url) => {
    expect(new URL(url).hostname).toBe('127.0.0.1');
    const denied = await fetch(new URL('/wrong.mp4', url));
    expect(denied.status).toBe(404);
    const malformed = await fetch(url, { headers: { Range: 'bytes=0-0,2-2' } });
    expect(malformed.status).toBe(416);
    expect(readVerifiedBlock).not.toHaveBeenCalled();
    const response = await fetch(url, { headers: { Range: `bytes=${byteLength - 3}-` } });
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe(`bytes ${byteLength - 3}-${byteLength - 1}/${byteLength}`);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.of(0x42, 0x42, 0x42));
    return url;
  });
  expect(readVerifiedBlock.mock.calls).toEqual([[Math.floor((byteLength - 3) / STUDIO_V2_BLOCK_BYTES), expect.any(AbortSignal)]]);
  await expect(fetch(url)).rejects.toThrow();
});

it('cancels an in-flight block read when the worker is interrupted', async () => {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
  let readSignal: AbortSignal | undefined;
  await expect(withStudioSeekableProbe({ byteLength: 1, signal,
    async readVerifiedBlock(_index, blockSignal) {
      readSignal = blockSignal;
      controller.abort();
      blockSignal.throwIfAborted();
      return new Uint8Array([7]);
    },
  }, async (url) => {
    await fetch(url).catch(() => {});
    return 'report';
  })).rejects.toThrow();
  expect(readSignal?.aborted).toBe(true);
});

it('fails closed rather than returning a successful inspection when the read budget is exhausted', async () => {
  const readVerifiedBlock = jest.fn(async () => new Uint8Array([7]));
  await expect(withStudioSeekableProbe({ byteLength: 1, readVerifiedBlock, signal: AbortSignal.timeout(5000) }, async (url) => {
    for (let i = 0; i < 9; i++) {
      const response = await fetch(url);
      await response.arrayBuffer().catch(() => {});
    }
    return 'report';
  })).rejects.toThrow();
  expect(readVerifiedBlock).toHaveBeenCalledTimes(8);
});

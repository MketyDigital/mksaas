import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

import { STUDIO_V2_BLOCK_BYTES, studioLargeMediaBlock } from '@/shared/infrastructure/studio-large-media-plan';

export type StudioProbeBlockReader = (index: number, signal: AbortSignal) => Promise<Uint8Array>;

/** Feed FFprobe the original offsets and bytes, not a synthetic MP4. */
export async function withStudioSeekableProbe<T>(input: {
  byteLength: number;
  readVerifiedBlock: StudioProbeBlockReader;
  signal: AbortSignal;
}, inspect: (url: string, signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  const signal = AbortSignal.any([input.signal, stop.signal, AbortSignal.timeout(60_000)]);
  signal.throwIfAborted();
  studioLargeMediaBlock(input.byteLength, 0);
  const path = '/' + randomBytes(24).toString('hex') + '.mp4';
  let reads = 0, requests = 0, active = 0;
  const server = createServer({ maxHeaderSize: 4096 }, (req, res) => {
    const match = /^bytes=(\d{1,11})-(\d{0,11})$/.exec(req.headers.range ?? '');
    const start = match ? Number(match[1]) : 0;
    const end = match?.[2] ? Math.min(Number(match[2]), input.byteLength - 1) : input.byteLength - 1;
    if (req.url !== path || req.method !== 'GET' || req.headers.host !== new URL(url).host) {
      res.writeHead(404, { Connection: 'close' }).end();
      return;
    }
    if (++requests > 24 || active >= 2 || signal.aborted) {
      res.writeHead(503, { Connection: 'close' }).end();
      stop.abort();
      return;
    }
    if ((req.headers.range && !match) || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${input.byteLength}`, Connection: 'close' }).end();
      return;
    }
    const disconnected = new AbortController();
    const requestSignal = AbortSignal.any([signal, disconnected.signal]);
    res.once('close', () => disconnected.abort());
    active++;
    void (async () => {
      try {
        res.writeHead(match ? 206 : 200, {
          'Accept-Ranges': 'bytes', 'Content-Type': 'video/mp4', 'Content-Length': end - start + 1,
          ...(match ? { 'Content-Range': `bytes ${start}-${end}/${input.byteLength}` } : {}),
          Connection: 'close',
        });
        for (let offset = start; offset <= end;) {
          requestSignal.throwIfAborted();
          const index = Math.floor(offset / STUDIO_V2_BLOCK_BYTES);
          if (++reads > 8) throw new Error('Studio probe read budget exhausted.');
          const block = studioLargeMediaBlock(input.byteLength, index);
          const bytes = await input.readVerifiedBlock(index, requestSignal);
          requestSignal.throwIfAborted();
          if (bytes.byteLength !== block.length) throw new Error('Studio probe block size mismatch.');
          const first = offset - block.offset;
          const count = Math.min(block.length - first, end - offset + 1);
          if (!res.write(bytes.subarray(first, first + count))) await once(res, 'drain', { signal: requestSignal });
          offset += count;
        }
        res.end();
      } catch {
        if (!disconnected.signal.aborted) stop.abort();
        res.destroy();
      } finally { active--; }
    })();
  });
  server.maxConnections = 8;
  let url = '';
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Studio probe listener unavailable.');
    url = `http://127.0.0.1:${address.port}${path}`;
    signal.throwIfAborted();
    const result = await inspect(url, signal);
    signal.throwIfAborted();
    return result;
  } finally {
    stop.abort();
    if (server.listening) await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
}

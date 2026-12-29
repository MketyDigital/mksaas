/** @jest-environment node */
import { createHash } from 'node:crypto';

import { studioVerifiedVideoMultipart } from './studio-verified-video-multipart';

const chunk = new Uint8Array(1_000_000).fill(7);
const count = 25;
const hash = createHash('sha256');
for (let i = 0; i < count; i++) hash.update(chunk);
const expected = { byteLength: chunk.byteLength * count, sha256: hash.digest('hex') };

function source() {
  let remaining = count;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (remaining-- > 0) controller.enqueue(chunk);
      else controller.close();
    },
  });
}

describe('verified Studio multipart', () => {
  test('streams the reserved bytes with a matching content length', async () => {
    const upload = studioVerifiedVideoMultipart(source(), expected, new AbortController().signal);
    const bytes = new Uint8Array(await new Response(upload.body).arrayBuffer());
    expect(bytes.byteLength).toBe(upload.contentLength);
    expect(new TextDecoder().decode(bytes.slice(0, 150))).toContain('Content-Type: video/mp4');
  });

  test('rejects mismatched digests and aborted uploads', async () => {
    const upload = studioVerifiedVideoMultipart(source(), { ...expected, sha256: '0'.repeat(64) }, new AbortController().signal);
    await expect(new Response(upload.body).arrayBuffer()).rejects.toThrow('integrity');
    const controller = new AbortController();
    const aborted = studioVerifiedVideoMultipart(source(), expected, controller.signal);
    controller.abort();
    await expect(new Response(aborted.body).arrayBuffer()).rejects.toThrow();
  });
});

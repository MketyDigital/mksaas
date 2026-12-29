import { createHash, randomBytes } from 'node:crypto';

import { STUDIO_MULTIPART_ANALYSIS_BYTES } from './studio-analysis-limits';

/** Bounded server-side multipart body for a previously authorized, immutable
 * Studio revision. The storage adapter verifies and pins the object ETag
 * before returning the stream. Recheck its bytes while forwarding.
 */
export function studioVerifiedVideoMultipart(source: ReadableStream<Uint8Array>,
  expected: { byteLength: number; sha256: string }, signal: AbortSignal) {
  if (!Number.isSafeInteger(expected.byteLength) || expected.byteLength <= 24_000_000 ||
      expected.byteLength > STUDIO_MULTIPART_ANALYSIS_BYTES || !/^[a-f0-9]{64}$/.test(expected.sha256)) {
    throw new Error('Large Studio media unavailable.');
  }
  const boundary = 'mkety-' + randomBytes(24).toString('hex');
  const encoder = new TextEncoder();
  const prefix = encoder.encode('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="source.mp4"\r\nContent-Type: video/mp4\r\n\r\n');
  const suffix = encoder.encode('\r\n--' + boundary + '--\r\n');
  const reader = source.getReader();
  const hash = createHash('sha256');
  let size = 0, stage = 0;
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort', stop);
    reader.releaseLock();
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        signal.throwIfAborted();
        if (stage === 0) { stage = 1; controller.enqueue(prefix); return; }
        const part = await reader.read();
        signal.throwIfAborted();
        if (part.done) {
          if (size !== expected.byteLength || hash.digest('hex') !== expected.sha256) throw new Error('Studio media integrity mismatch.');
          controller.enqueue(suffix);
          controller.close();
          close();
          return;
        }
        size += part.value.byteLength;
        if (size > expected.byteLength) throw new Error('Studio media exceeds reservation.');
        hash.update(part.value);
        controller.enqueue(part.value);
      } catch (error) {
        await reader.cancel().catch(() => {});
        close();
        controller.error(error);
      }
    },
    async cancel() {
      await reader.cancel().catch(() => {});
      close();
    },
  });
  return { body, contentType: 'multipart/form-data; boundary=' + boundary,
    contentLength: prefix.byteLength + expected.byteLength + suffix.byteLength };
}

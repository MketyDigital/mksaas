import { createHash, timingSafeEqual } from 'node:crypto';

import { MAX_PRIVATE_MEDIA_BYTES } from './private-artifact-content';
import { STUDIO_LARGE_UPLOAD_BYTES } from './studio-upload-limits';

async function consumePrivateObject(
  stream: ReadableStream<Uint8Array>,
  contentLength: number | undefined,
  maxBytes: number,
  signal: AbortSignal,
  consume: (value: Uint8Array, offset: number) => void,
  ceiling = MAX_PRIVATE_MEDIA_BYTES,
): Promise<number> {
  const reader = stream.getReader();
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1 ||
      maxBytes > ceiling ||
      (contentLength !== undefined && (!Number.isSafeInteger(contentLength) || contentLength < 0 || contentLength > maxBytes))
    ) {
      throw new Error('Private object exceeds the read limit.');
    }
    let offset = 0;
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return offset;
      if (offset + value.byteLength > maxBytes) throw new Error('Private object exceeds the read limit.');
      consume(value, offset);
      offset += value.byteLength;
    }
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readPrivateObject(
  stream: ReadableStream<Uint8Array>,
  contentLength: number | undefined,
  maxBytes: number,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  const length = await consumePrivateObject(stream, contentLength, maxBytes, signal, (value, offset) => {
    bytes ??= new Uint8Array(maxBytes);
    bytes.set(value, offset);
  });
  if (!bytes) return new ArrayBuffer(0);
  return length === maxBytes ? bytes.buffer : bytes.slice(0, length).buffer;
}

export async function verifyPrivateObjectStream(
  stream: ReadableStream<Uint8Array>,
  contentLength: number | undefined,
  expected: { byteLength: number; sha256: string },
  signal: AbortSignal,
  allowLargeStudioTransfer = false,
): Promise<void> {
  const hash = createHash('sha256');
  const length = await consumePrivateObject(stream, contentLength, expected.byteLength, signal, (value) => {
    hash.update(value);
  }, allowLargeStudioTransfer ? STUDIO_LARGE_UPLOAD_BYTES : MAX_PRIVATE_MEDIA_BYTES);
  if (length !== expected.byteLength) throw new Error('Artifact size mismatch.');
  const digest = hash.digest();
  if (!/^[a-f0-9]{64}$/.test(expected.sha256) || !timingSafeEqual(digest, Buffer.from(expected.sha256, 'hex'))) {
    throw new Error('Artifact checksum mismatch.');
  }
}

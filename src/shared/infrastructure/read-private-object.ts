import { MAX_PRIVATE_MEDIA_BYTES } from './private-artifact-content';

export async function readPrivateObject(
  stream: ReadableStream<Uint8Array>,
  contentLength: number | undefined,
  maxBytes: number,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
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
      maxBytes > MAX_PRIVATE_MEDIA_BYTES ||
      (contentLength !== undefined && contentLength > maxBytes)
    ) {
      throw new Error('Private object exceeds the read limit.');
    }
    const bytes = new Uint8Array(maxBytes);
    let offset = 0;
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) return offset === maxBytes ? bytes.buffer : bytes.slice(0, offset).buffer;
      if (offset + value.byteLength > maxBytes) throw new Error('Private object exceeds the read limit.');
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

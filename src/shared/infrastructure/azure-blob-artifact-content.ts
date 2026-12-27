import { MAX_PRIVATE_MEDIA_BYTES, type PrivateObjectContent } from './private-artifact-content';
import { readPrivateObject, verifyPrivateObjectStream } from './read-private-object';
import { STUDIO_LARGE_UPLOAD_BYTES } from './studio-upload-limits';

/** Use a server identity scoped to the configured Azure Storage container. */
export function createAzureBlobArtifactContent(config: {
  account: string;
  container: string;
  getStorageToken(signal: AbortSignal): Promise<string>;
  fetcher?: typeof fetch;
}): PrivateObjectContent {
  if (
    !/^[a-z0-9]{3,24}$/.test(config.account) ||
    !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(config.container)
  ) {
    throw new Error('Invalid Azure private storage configuration.');
  }
  const base = `https://${config.account}.blob.core.windows.net/${config.container}/`;
  async function request(key: string, init: RequestInit, signal: AbortSignal) {
    if (!/^private\/v1\/(ai-workspace|studio|factsport-tv)(\/[a-z0-9][a-z0-9_-]{0,127}){4}$/.test(key)) {
      throw new Error('Invalid Azure private object key.');
    }
    signal.throwIfAborted();
    const token = await config.getStorageToken(signal);
    signal.throwIfAborted();
    return (config.fetcher ?? fetch)(base + key, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'x-ms-version': '2023-11-03',
        'x-ms-date': new Date().toUTCString(),
        ...init.headers,
      },
      signal,
      redirect: 'error',
    });
  }
  async function open(key: string, signal: AbortSignal) {
    const response = await request(key, { method: 'GET' }, signal);
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw new Error('Azure private object is unavailable.');
    }
    const length = response.headers.get('Content-Length');
    return { body: response.body, length: length === null ? undefined : Number(length) };
  }
  return {
    provider: 'azure-blob',
    async read(key, maxBytes, signal) {
      const { body, length } = await open(key, signal);
      return readPrivateObject(body, length, maxBytes, signal);
    },
    async verify(key, expected, signal) {
      const { body, length } = await open(key, signal);
      return verifyPrivateObjectStream(body, length, expected, signal, key.startsWith('private/v1/studio/'));
    },
    async openVerifiedStream(key, expected, signal) {
      // Verify the complete object before retrieving that exact strong ETag.
      if (!key.startsWith('private/v1/studio/') || expected.byteLength <= MAX_PRIVATE_MEDIA_BYTES ||
          expected.byteLength > STUDIO_LARGE_UPLOAD_BYTES) throw new Error('Large Studio transfer unavailable.');
      const valid = (response: Response) => response.status === 200 && response.body &&
        response.headers.get('content-length') === String(expected.byteLength) &&
        !response.headers.has('content-encoding') && !response.headers.has('content-range') &&
        /^"[!-~]{1,128}"$/.test(response.headers.get('etag') ?? '');
      const first = await request(key, { method: 'GET', cache: 'no-store', headers: { 'Accept-Encoding': 'identity' } }, signal);
      if (!valid(first)) { await first.body?.cancel().catch(() => {}); throw new Error('Large Studio transfer unavailable.'); }
      const etag = first.headers.get('etag')!;
      await verifyPrivateObjectStream(first.body!, expected.byteLength, expected, signal, true);
      const second = await request(key, { method: 'GET', cache: 'no-store', headers: { 'If-Match': etag, 'Accept-Encoding': 'identity' } }, signal);
      if (!valid(second) || second.headers.get('etag') !== etag) {
        await second.body?.cancel().catch(() => {});
        throw new Error('Large Studio revision changed.');
      }
      const reader = second.body!.getReader();
      let size = 0;
      let closed = false;
      const abort = () => { void reader.cancel().catch(() => {}); };
      signal.addEventListener('abort', abort, { once: true });
      const close = () => { if (!closed) { closed = true; signal.removeEventListener('abort', abort); reader.releaseLock(); } };
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            signal.throwIfAborted();
            const part = await reader.read();
            signal.throwIfAborted();
            if (part.done) {
              if (size !== expected.byteLength) throw new Error('Incomplete Studio transfer.');
              close(); controller.close(); return;
            }
            size += part.value.byteLength;
            if (size > expected.byteLength) throw new Error('Studio transfer exceeds reservation.');
            controller.enqueue(part.value);
          } catch (error) {
            await reader.cancel().catch(() => {}); close(); controller.error(error);
          }
        },
        async cancel() { if (!closed) { await reader.cancel().catch(() => {}); close(); } },
      });
    },
    async putIfAbsent(key, bytes, contentType, signal) {
      const response = await request(
        key,
        {
          method: 'PUT',
          headers: { 'If-None-Match': '*', 'x-ms-blob-type': 'BlockBlob', 'Content-Type': contentType },
          body: bytes,
        },
        signal,
      );
      await response.body?.cancel().catch(() => {});
      if (
        response.status === 412 ||
        (response.status === 409 && response.headers.get('x-ms-error-code') === 'BlobAlreadyExists')
      ) {
        return 'exists';
      }
      if (response.status !== 201) throw new Error('Azure private object could not be created.');
      return 'created';
    },
  };
}

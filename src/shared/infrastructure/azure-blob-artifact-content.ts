import type { PrivateObjectContent } from './private-artifact-content';
import { readPrivateObject, verifyPrivateObjectStream } from './read-private-object';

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
      return verifyPrivateObjectStream(body, length, expected, signal);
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

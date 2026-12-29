import { createHash } from 'node:crypto';

import { type PrivateArtifact, privateArtifactKey, verifyArtifactBytes } from './private-artifacts';
import { studioUploadBlockLength, type StudioUploadManifest, studioUploadManifest } from './studio-upload-manifest';

function blockId(index: number) { return btoa('mkety-v1-' + String(index).padStart(2, '0')); }

/** Server-owned, exact-revision block uploads. Never issue browser SAS or accept
 * arbitrary block IDs. The caller must pin the manifest and reserve allowance
 * before invoking this adapter. All writes are bounded to the reserved layout. */
export function createAzureStudioBlockUpload(config: {
  account: string; container: string;
  getStorageToken(signal: AbortSignal): Promise<string>; fetcher?: typeof fetch;
}) {
  if (!/^[a-z0-9]{3,24}$/.test(config.account) ||
      !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(config.container)) {
    throw new Error('Invalid Azure private storage configuration.');
  }
  const base = 'https://' + config.account + '.blob.core.windows.net/' + config.container + '/';
  function checked(artifact: PrivateArtifact, raw: StudioUploadManifest) {
    const manifest = studioUploadManifest.parse(raw);
    if (artifact.revision.product !== 'studio' || artifact.storage !== 'azure-blob' ||
        artifact.byteLength !== manifest.byteLength || artifact.sha256 !== manifest.sha256 ||
        !['image/png','audio/wav','audio/mpeg','audio/flac','video/mp4'].includes(artifact.contentType)) {
      throw new Error('Studio upload identity mismatch.');
    }
    return manifest;
  }
  async function write(artifact: PrivateArtifact, query: string, body: Uint8Array<ArrayBuffer> | string,
    headers: Record<string,string>, signal: AbortSignal) {
    signal.throwIfAborted();
    const token = await config.getStorageToken(signal);
    signal.throwIfAborted();
    const response = await (config.fetcher ?? fetch)(base + privateArtifactKey(artifact.revision) + query, {
      method: 'PUT', body, headers: { Authorization: 'Bearer ' + token, 'x-ms-version': '2023-11-03',
        'x-ms-date': new Date().toUTCString(), ...headers }, signal, redirect: 'error', cache: 'no-store',
    });
    await response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    return response;
  }
  return {
    async stage(artifact: PrivateArtifact, raw: StudioUploadManifest, index: number, bytes: ArrayBuffer, signal: AbortSignal) {
      const manifest = checked(artifact, raw);
      await verifyArtifactBytes({ byteLength: studioUploadBlockLength(manifest, index), sha256: manifest.chunkSha256[index]! }, bytes);
      const value = new Uint8Array(bytes);
      const response = await write(artifact, '?comp=block&blockid=' + encodeURIComponent(blockId(index)), value, {
        'Content-Type': 'application/octet-stream', 'Content-MD5': createHash('md5').update(value).digest('base64'),
      }, signal);
      if (response.status !== 201) throw new Error('Studio upload block unavailable.');
    },
    async commit(artifact: PrivateArtifact, raw: StudioUploadManifest, signal: AbortSignal) {
      const manifest = checked(artifact, raw);
      const xml = '<?xml version="1.0" encoding="utf-8"?><BlockList>' +
        manifest.chunkSha256.map((_, index) => '<Uncommitted>' + blockId(index) + '</Uncommitted>').join('') + '</BlockList>';
      const response = await write(artifact, '?comp=blocklist', xml, {
        'Content-Type': 'application/xml', 'x-ms-blob-content-type': artifact.contentType, 'If-None-Match': '*',
      }, signal);
      if (response.status === 201) return 'created' as const;
      if (response.status === 412 || (response.status === 409 && response.headers.get('x-ms-error-code') === 'BlobAlreadyExists')) {
        return 'exists' as const;
      }
      throw new Error('Studio upload commit unavailable.');
    },
  };
}

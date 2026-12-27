import { type PrivateArtifact, privateArtifactKey } from './private-artifacts';
import { studioDirectBlockId, studioStagingPath } from './studio-direct-upload';
import { studioLargeMediaManifest, type StudioLargeMediaManifest } from './studio-large-media-plan';
import { verifyStudioStagedStream } from './studio-staged-verification';
import { consumeVerifiedStudioBlocks } from './studio-verified-blocks';

const unavailable = () => new Error('Studio promotion unavailable.');
const containerName = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/;
const strongEtag = (value: string | null): value is string => Boolean(value && /^"[^"\r\n]{1,128}"$/.test(value));

/** Worker-only promotion. Browser grants can write only to the separate
 * staging container. No artifact is marked ready here. */
export async function promoteAzureStudioStaging(config: {
  account: string; stagingContainer: string; artifactContainer: string;
  sessionId: string; sourceEtag: string; artifact: PrivateArtifact; manifest: StudioLargeMediaManifest;
  getStorageToken(signal: AbortSignal): Promise<string>; fetcher?: typeof fetch;
}, signal: AbortSignal) {
  const manifest = studioLargeMediaManifest.parse(config.manifest);
  const artifact = config.artifact;
  if (!/^[a-z0-9]{3,24}$/.test(config.account) || !containerName.test(config.stagingContainer) ||
      !containerName.test(config.artifactContainer) || config.stagingContainer === config.artifactContainer ||
      !strongEtag(config.sourceEtag) || artifact.revision.product !== 'studio' || artifact.storage !== 'azure-blob' ||
      artifact.contentType !== manifest.contentType || artifact.byteLength !== manifest.byteLength ||
      artifact.sha256 !== manifest.sha256) throw unavailable();
  const root = 'https://' + config.account + '.blob.core.windows.net/';
  const source = root + config.stagingContainer + '/' + studioStagingPath(artifact.revision.tenantId, config.sessionId);
  const destination = root + config.artifactContainer + '/' + privateArtifactKey(artifact.revision);
  const fetcher = config.fetcher ?? fetch;
  let token = '', tokenAt = 0;
  async function request(url: string, method: string, headers: Record<string, string> = {}, body?: BodyInit) {
    signal.throwIfAborted();
    if (!token || Date.now() - tokenAt >= 5 * 60_000) {
      token = await config.getStorageToken(signal);
      tokenAt = Date.now();
    }
    signal.throwIfAborted();
    return fetcher(url, { method, body, signal, redirect: 'error', cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token, 'x-ms-version': '2023-11-03',
        'x-ms-date': new Date().toUTCString(), ...headers } });
  }
  async function verifyDestination(etag: string) {
    const response = await request(destination, 'GET', { 'If-Match': etag, 'Accept-Encoding': 'identity' });
    if (response.status !== 200 || !response.body || response.headers.get('etag') !== etag ||
        response.headers.has('content-encoding') || response.headers.has('content-range')) {
      await response.body?.cancel().catch(() => {});
      throw unavailable();
    }
    await verifyStudioStagedStream(response.body, Number(response.headers.get('content-length')), manifest, signal);
  }
  const existing = await request(destination, 'HEAD');
  const existingEtag = existing.headers.get('etag');
  await existing.body?.cancel().catch(() => {});
  if (existing.status === 200) {
    if (!strongEtag(existingEtag)) throw unavailable();
    await verifyDestination(existingEtag);
    return { etag: existingEtag };
  }
  if (existing.status !== 404) throw unavailable();
  const response = await request(source, 'GET', { 'If-Match': config.sourceEtag, 'Accept-Encoding': 'identity' });
  if (response.status !== 200 || !response.body || response.headers.get('etag') !== config.sourceEtag ||
      response.headers.get('content-length') !== String(manifest.byteLength) ||
      response.headers.has('content-encoding') || response.headers.has('content-range')) {
    await response.body?.cancel().catch(() => {});
    throw unavailable();
  }
  await consumeVerifiedStudioBlocks(response.body, manifest, signal, async (index, bytes) => {
    if (index === 0 && (bytes.length < 12 || new TextDecoder().decode(bytes.subarray(4, 8)) !== 'ftyp')) throw unavailable();
    const url = new URL(destination);
    url.searchParams.set('comp', 'block');
    url.searchParams.set('blockid', studioDirectBlockId(index));
    const staged = await request(url.toString(), 'PUT', { 'Content-Type': 'application/octet-stream' }, bytes);
    await staged.body?.cancel().catch(() => {});
    if (staged.status !== 201) throw unavailable();
  });
  signal.throwIfAborted();
  const list = '<?xml version="1.0" encoding="utf-8"?><BlockList>' +
    manifest.chunkSha256.map((_, index) => '<Uncommitted>' + studioDirectBlockId(index) + '</Uncommitted>').join('') + '</BlockList>';
  const committed = await request(destination + '?comp=blocklist', 'PUT', {
    'Content-Type': 'application/xml', 'x-ms-blob-content-type': 'video/mp4', 'If-None-Match': '*',
  }, list);
  const etag = committed.headers.get('etag');
  await committed.body?.cancel().catch(() => {});
  if (committed.status !== 201 || !strongEtag(etag)) throw unavailable();
  await verifyDestination(etag);
  signal.throwIfAborted();
  return { etag };
}

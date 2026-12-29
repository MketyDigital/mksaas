import { createHmac } from 'node:crypto';

import type { createAzureBlobDelegationKeySource } from './azure-blob-artifact-grants';
import { type PrivateArtifact, privateArtifactKey } from './private-artifacts';
import { studioDirectBlockId, studioStagingPath } from './studio-direct-upload';
import { studioLargeMediaManifest, type StudioLargeMediaManifest } from './studio-large-media-plan';
import { verifyStudioStagedStream } from './studio-staged-verification';
import { consumeVerifiedStudioBlocks } from './studio-verified-blocks';

const unavailable = () => new Error('Studio promotion unavailable.');
const containerName = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/;
const strongEtag = (value: string | null): value is string => Boolean(value && /^"[^"\r\n]{1,128}"$/.test(value));
const missingBlob = (response: Response) => response.status === 404 && response.headers.get('x-ms-error-code') === 'BlobNotFound';

type DestinationConfig = {
  account: string; artifactContainer: string; artifact: PrivateArtifact; manifest: StudioLargeMediaManifest;
  getStorageToken(signal: AbortSignal): Promise<string>; fetcher?: typeof fetch;
};

function studioDestination(config: DestinationConfig, signal: AbortSignal) {
  const manifest = studioLargeMediaManifest.parse(config.manifest);
  const artifact = config.artifact;
  if (!/^[a-z0-9]{3,24}$/.test(config.account) || !containerName.test(config.artifactContainer) ||
      artifact.revision.product !== 'studio' || artifact.storage !== 'azure-blob' ||
      artifact.contentType !== manifest.contentType || artifact.byteLength !== manifest.byteLength ||
      artifact.sha256 !== manifest.sha256) throw unavailable();
  const root = 'https://' + config.account + '.blob.core.windows.net/';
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
  return { root, destination, request, verifyDestination, manifest };
}

/** Point-in-time storage observation only: neither a missing blob nor an empty
 * active key establishes that a promotion writer has been fenced. */
export async function inspectAzureStudioPromotion(config: DestinationConfig, signal: AbortSignal) {
  const { destination, request, verifyDestination } = studioDestination(config, signal);
  const response = await request(destination, 'HEAD');
  const etag = response.headers.get('etag');
  await response.body?.cancel().catch(() => {});
  signal.throwIfAborted();
  if (missingBlob(response)) {
    const blocks = await request(destination + '?comp=blocklist&blocklisttype=all', 'GET');
    await blocks.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    if (missingBlob(blocks)) return 'blob-not-found-on-both-reads' as const;
    if (blocks.status === 200) return 'block-list-present' as const;
    throw unavailable();
  }
  if (response.status !== 200 || !strongEtag(etag)) throw unavailable();
  await verifyDestination(etag);
  signal.throwIfAborted();
  return 'verified' as const;
}

type WriteDelegationKeySource = ReturnType<typeof createAzureBlobDelegationKeySource>;

function promotionGrant(account: string, resourcePath: string, key: Awaited<ReturnType<WriteDelegationKeySource>>, expiry: Date) {
  const now = Date.now();
  const expiresAt = expiry.getTime();
  const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/;
  const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (!(expiresAt > now && expiresAt <= now + 15 * 60_000) ||
      !guid.test(key.objectId) || !guid.test(key.tenantId) || key.service !== 'b' ||
      !/^\d{4}-\d\d-\d\d$/.test(key.version) || !iso.test(key.startsAt) || !iso.test(key.expiresAt) ||
      !(Date.parse(key.startsAt) <= now && Date.parse(key.expiresAt) >= expiresAt) ||
      !/^[A-Za-z0-9+/]{43}=$/.test(key.value)) throw unavailable();
  const se = expiry.toISOString();
  const version = '2023-11-03';
  const sig = createHmac('sha256', Buffer.from(key.value, 'base64')).update([
    'w', '', se, '/blob/' + account + resourcePath, key.objectId, key.tenantId,
    key.startsAt, key.expiresAt, key.service, key.version, '', '', '', '', 'https', version, 'b',
    '', '', '', '', '', '', '',
  ].join('\n')).digest('base64');
  return { sp: 'w', se, skoid: key.objectId, sktid: key.tenantId, skt: key.startsAt,
    ske: key.expiresAt, sks: key.service, skv: key.version, spr: 'https', sv: version, sr: 'b', sig };
}

/** Browser grants can write only to staging; promotion writes use a server-only exact-blob grant. */
export async function promoteAzureStudioStaging(config: DestinationConfig & {
  stagingContainer: string; sessionId: string; sourceEtag: string;
  writeExpiresAt: Date; getWriteDelegationKey: WriteDelegationKeySource;
}, signal: AbortSignal) {
  if (!containerName.test(config.stagingContainer) || config.stagingContainer === config.artifactContainer ||
      !strongEtag(config.sourceEtag)) throw unavailable();
  const { root, destination, request, verifyDestination, manifest } = studioDestination(config, signal);
  const source = root + config.stagingContainer + '/' + studioStagingPath(config.artifact.revision.tenantId, config.sessionId);
  const existing = await request(destination, 'HEAD');
  const existingEtag = existing.headers.get('etag');
  await existing.body?.cancel().catch(() => {});
  if (existing.status === 200) {
    if (!strongEtag(existingEtag)) throw unavailable();
    await verifyDestination(existingEtag);
    return { etag: existingEtag };
  }
  if (!missingBlob(existing)) throw unavailable();
  const destinationUrl = new URL(destination);
  const key = await config.getWriteDelegationKey(signal);
  const grant = promotionGrant(config.account, destinationUrl.pathname, key, config.writeExpiresAt);
  const fetcher = config.fetcher ?? fetch;
  async function write(component: 'block' | 'blocklist', headers: Record<string, string>, body: BodyInit, blockId?: string) {
    signal.throwIfAborted();
    if (Date.now() >= config.writeExpiresAt.getTime()) throw unavailable();
    const url = new URL(destinationUrl);
    url.search = new URLSearchParams({ ...grant, comp: component, ...(blockId ? { blockid: blockId } : {}) }).toString();
    try {
      return await fetcher(url, { method: 'PUT', body, signal, redirect: 'error', cache: 'no-store',
        headers: { 'x-ms-version': grant.sv, ...headers } });
    } catch {
      signal.throwIfAborted();
      throw unavailable();
    }
  }
  const response = await request(source, 'GET', { 'If-Match': config.sourceEtag, 'Accept-Encoding': 'identity' });
  if (response.status !== 200 || !response.body || response.headers.get('etag') !== config.sourceEtag ||
      response.headers.get('content-length') !== String(manifest.byteLength) ||
      response.headers.has('content-encoding') || response.headers.has('content-range')) {
    await response.body?.cancel().catch(() => {});
    throw unavailable();
  }
  await consumeVerifiedStudioBlocks(response.body, manifest, signal, async (index, bytes) => {
    if (index === 0 && (bytes.length < 12 || new TextDecoder().decode(bytes.subarray(4, 8)) !== 'ftyp')) throw unavailable();
    const staged = await write('block', { 'Content-Type': 'application/octet-stream' }, bytes, studioDirectBlockId(index));
    await staged.body?.cancel().catch(() => {});
    if (staged.status !== 201) throw unavailable();
  });
  signal.throwIfAborted();
  const list = '<?xml version="1.0" encoding="utf-8"?><BlockList>' +
    manifest.chunkSha256.map((_, index) => '<Uncommitted>' + studioDirectBlockId(index) + '</Uncommitted>').join('') + '</BlockList>';
  const committed = await write('blocklist', {
    'Content-Type': 'application/xml', 'x-ms-blob-content-type': 'video/mp4', 'If-None-Match': '*',
  }, list);
  const etag = committed.headers.get('etag');
  await committed.body?.cancel().catch(() => {});
  if (committed.status !== 201 || !strongEtag(etag)) throw unavailable();
  await verifyDestination(etag);
  signal.throwIfAborted();
  return { etag };
}

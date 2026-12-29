import { createHmac } from 'node:crypto';

import { readPrivateObject } from './read-private-object';
import { type StudioDirectUploadGrant, studioStagingPath } from './studio-direct-upload';
import type { StudioLargeMediaManifest } from './studio-large-media-plan';
import { verifyStudioStagedStream } from './studio-staged-verification';

const VERSION = '2020-12-06';
const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/;
const unavailable = () => new Error('Studio staging access unavailable.');
type DelegationKey = { oid: string; tid: string; start: string; expiry: string; service: string; version: string; value: string };

function parseDelegationKey(xml: string): DelegationKey {
  // Azure returns a fixed set of scalar fields. Reject entities and duplicate
  // fields rather than interpreting arbitrary XML.
  if (xml.includes('&') || !xml.includes('<UserDelegationKey>') || !xml.includes('</UserDelegationKey>') ||
      xml.includes('<SignedDelegatedUserTid>')) throw unavailable();
  const field = (name: string) => {
    const matches = [...xml.matchAll(new RegExp('<' + name + '>([^<>]+)</' + name + '>', 'g'))];
    if (matches.length !== 1) throw unavailable();
    return matches[0]![1]!;
  };
  const key = { oid: field('SignedOid'), tid: field('SignedTid'), start: field('SignedStart'),
    expiry: field('SignedExpiry'), service: field('SignedService'), version: field('SignedVersion'), value: field('Value') };
  if (!guid.test(key.oid) || !guid.test(key.tid) || !iso.test(key.start) || !iso.test(key.expiry) ||
      key.service !== 'b' || !/^\d{4}-\d\d-\d\d$/.test(key.version) ||
      !/^[A-Za-z0-9+/]{40,128}={0,2}$/.test(key.value)) throw unavailable();
  return key;
}

/** Sign only a write-only blob SAS for the dedicated staging container.
 * The caller must durably record the grant expiry and reauthorize the session
 * before returning the grant to a browser. Never use this for final objects. */
export function signStudioStagingGrant(config: {
  account: string; container: string; tenantId: string; sessionId: string;
  expiresAt: string; key: DelegationKey; now?: number;
}): StudioDirectUploadGrant {
  const { account, container, key, sessionId, expiresAt } = config;
  const now = config.now ?? Date.now();
  const expiry = Date.parse(expiresAt);
  if (!/^[a-z0-9]{3,24}$/.test(account) || !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(container) ||
      !iso.test(expiresAt) || !Number.isFinite(expiry) || expiry <= now || expiry > now + 15 * 60_000 ||
      !guid.test(key.oid) || !guid.test(key.tid) || key.service !== 'b' ||
      !/^\d{4}-\d\d-\d\d$/.test(key.version) || !iso.test(key.start) || !iso.test(key.expiry) ||
      !(Date.parse(key.start) <= now && Date.parse(key.expiry) >= expiry) ||
      !/^[A-Za-z0-9+/]{40,128}={0,2}$/.test(key.value)) throw unavailable();
  const path = studioStagingPath(config.tenantId, sessionId);
  const resource = '/blob/' + account + '/' + container + '/' + path;
  const signature = createHmac('sha256', Buffer.from(key.value, 'base64')).update([
    'w', '', expiresAt, resource, key.oid, key.tid, key.start, key.expiry, key.service, key.version,
    '', '', '', '', 'https', VERSION, 'b', '', '', '', '', '', '', '',
  ].join('\n')).digest('base64');
  const query = new URLSearchParams({ sp: 'w', se: expiresAt, spr: 'https', sv: VERSION, sr: 'b',
    skoid: key.oid, sktid: key.tid, skt: key.start, ske: key.expiry, sks: key.service, skv: key.version, sig: signature });
  return { provider: 'azure-blob', sessionId, expiresAt,
    url: 'https://' + account + '.blob.core.windows.net/' + container + '/' + path + '?' + query.toString() };
}

/** Obtain a short-lived delegation key using the dedicated storage identity.
 * This adapter is internal until grant leases and immutable promotion exist. */
export function createAzureStudioStagingSigner(config: {
  account: string; container: string; getStorageToken(signal: AbortSignal): Promise<string>; fetcher?: typeof fetch;
}) {
  if (!/^[a-z0-9]{3,24}$/.test(config.account) ||
      !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(config.container)) throw unavailable();
  return {
    async sign(tenantId: string, sessionId: string, expiresAt: string, signal: AbortSignal, now = Date.now()) {
      studioStagingPath(tenantId, sessionId);
      signal.throwIfAborted();
      const start = new Date(now - 5 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      if (!iso.test(expiresAt) || Date.parse(expiresAt) <= now || Date.parse(expiresAt) > now + 10 * 60_000) throw unavailable();
      const keyExpiry = new Date(now + 20 * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      const token = await config.getStorageToken(signal);
      signal.throwIfAborted();
      const response = await (config.fetcher ?? fetch)('https://' + config.account +
        '.blob.core.windows.net/?restype=service&comp=userdelegationkey', {
        method: 'POST', redirect: 'error', cache: 'no-store', signal,
        headers: { Authorization: 'Bearer ' + token, 'x-ms-version': '2023-11-03',
          'x-ms-date': new Date(now).toUTCString(), 'Content-Type': 'application/xml' },
        body: '<?xml version="1.0" encoding="utf-8"?><KeyInfo><Start>' + start +
          '</Start><Expiry>' + keyExpiry + '</Expiry></KeyInfo>',
      });
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel().catch(() => {});
        throw unavailable();
      }
      const bytes = await readPrivateObject(response.body, undefined, 16_384, signal);
      const key = parseDelegationKey(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      signal.throwIfAborted();
      return signStudioStagingGrant({ account: config.account, container: config.container, tenantId, sessionId, expiresAt, key, now });
    },
  };
}

/** Verify one exact staging ETag with the server identity. Promotion must
 * condition its source read/copy on this ETag and independently verify the
 * destination before marking an artifact ready. */
export async function verifyAzureStudioStaging(config: {
  account: string; container: string; tenantId: string; sessionId: string;
  manifest: StudioLargeMediaManifest; getStorageToken(signal: AbortSignal): Promise<string>;
  fetcher?: typeof fetch;
}, signal: AbortSignal) {
  if (!/^[a-z0-9]{3,24}$/.test(config.account) ||
      !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(config.container)) throw unavailable();
  const path = studioStagingPath(config.tenantId, config.sessionId);
  const token = await config.getStorageToken(signal);
  signal.throwIfAborted();
  const response = await (config.fetcher ?? fetch)('https://' + config.account +
    '.blob.core.windows.net/' + config.container + '/' + path, {
    method: 'GET', redirect: 'error', cache: 'no-store', signal,
    headers: { Authorization: 'Bearer ' + token, 'x-ms-version': '2023-11-03',
      'x-ms-date': new Date().toUTCString(), 'Accept-Encoding': 'identity' },
  });
  const etag = response.headers.get('etag');
  const length = response.headers.get('content-length');
  if (response.status !== 200 || !response.body || !etag || !/^"[^"\r\n]{1,128}"$/.test(etag) ||
      length !== String(config.manifest.byteLength) || response.headers.has('content-encoding') ||
      response.headers.has('content-range')) {
    await response.body?.cancel().catch(() => {});
    throw unavailable();
  }
  await verifyStudioStagedStream(response.body, Number(length), config.manifest, signal);
  signal.throwIfAborted();
  return { etag, byteLength: config.manifest.byteLength, sha256: config.manifest.sha256 };
}


/** Inspect the exact committed staging identity; promotion verifies bytes. */
export async function readAzureStudioStagingIdentity(config: {
  account: string; container: string; tenantId: string; sessionId: string;
  byteLength: number; getStorageToken(signal: AbortSignal): Promise<string>; fetcher?: typeof fetch;
}, signal: AbortSignal) {
  if (!/^[a-z0-9]{3,24}$/.test(config.account) || !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(config.container)) throw unavailable();
  const path = studioStagingPath(config.tenantId, config.sessionId);
  const token = await config.getStorageToken(signal);
  signal.throwIfAborted();
  const response = await (config.fetcher ?? fetch)('https://' + config.account + '.blob.core.windows.net/' + config.container + '/' + path, {
    method: 'HEAD', redirect: 'error', cache: 'no-store', signal,
    headers: { Authorization: 'Bearer ' + token, 'x-ms-version': '2023-11-03', 'x-ms-date': new Date().toUTCString() },
  });
  await response.body?.cancel().catch(() => {});
  const etag = response.headers.get('etag');
  if (response.status !== 200 || !etag || !/^"[^"\r\n]{1,128}"$/.test(etag) ||
      response.headers.get('content-length') !== String(config.byteLength) || response.headers.has('content-encoding')) throw unavailable();
  signal.throwIfAborted();
  return etag;
}

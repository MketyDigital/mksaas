import { createHash } from 'node:crypto';
import { z } from 'zod';

import { MAX_PRIVATE_MEDIA_BYTES } from '@/shared/infrastructure/private-artifact-content';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';

import { studioVerifiedVideoMultipart } from './studio-verified-video-multipart';
import type { VideoIndexScope } from './video-index-lifecycle';
import { normalizeVideoIndexerEvidence } from './video-indexer-evidence';

const accountId = z.uuid();
const providerId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const uploadResponse = z.object({ id: providerId });
const indexResponse = z.object({ state: z.string().min(1).max(40) });
const locations = new Set(['australiaeast', 'centralindia', 'eastasia', 'eastus', 'eastus2', 'francecentral',
  'japaneast', 'northeurope', 'southcentralus', 'southeastasia', 'uksouth', 'westcentralus', 'westeurope', 'westus2']);
const unavailable = () => new Error('Video Indexer transport unavailable.');
type Media = { bytes: Uint8Array; contentType: 'video/mp4' | 'audio/wav' } |
  { stream: ReadableStream<Uint8Array>; byteLength: number; sha256: string; contentType: 'video/mp4' };
type Fetcher = typeof fetch;

/** Direct, private-byte Video Indexer adapter. Upload is submitted once by the
 * durable lifecycle claim; ambiguous failures are reconciled rather than retried.
 * Calls are made only when a server registration explicitly enables this adapter.
 */
export function createAzureVideoIndexerTransport(config: {
  location: string;
  accountId: string;
  getAccessToken(permission: 'read' | 'write', signal: AbortSignal): Promise<string>;
  readSource(scope: VideoIndexScope, signal: AbortSignal): Promise<Media>;
  fetcher?: Fetcher;
}) {
  if (!locations.has(config.location) || !accountId.safeParse(config.accountId).success) throw unavailable();
  const fetcher = config.fetcher ?? fetch;
  const account = accountId.parse(config.accountId);
  const base = 'https://api.videoindexer.ai/' + config.location + '/Accounts/' + account;
  async function token(permission: 'read' | 'write', signal: AbortSignal) {
    signal.throwIfAborted();
    const value = await config.getAccessToken(permission, signal);
    if (typeof value !== 'string' || value.length < 16 || value.length > 4096 || /[\r\n]/.test(value)) throw unavailable();
    signal.throwIfAborted();
    return value;
  }
  async function json(response: Response, signal: AbortSignal, maxBytes = 4_000_000) {
    if (!response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw unavailable();
    try {
      const bytes = await readPrivateObject(response.body, undefined, maxBytes, signal);
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
    } catch {
      throw unavailable();
    }
  }
  return {
    /** Compatible with advanceVideoIndex.submit. The key is a content/scope
     * digest, not a customer identity. No SAS URL or public object is issued.
     */
    async submit(scope: VideoIndexScope, key: string, signal: AbortSignal) {
      if (scope.product !== 'studio' || !digest.safeParse(key).success) throw unavailable();
      const media = await config.readSource(scope, signal);
      signal.throwIfAborted();
      if ((scope.preset === 'standard-video' && media.contentType !== 'video/mp4') ||
          (scope.preset === 'standard-audio' && media.contentType !== 'audio/wav') ||
          ('bytes' in media ? media.bytes.byteLength < 1 || media.bytes.byteLength > MAX_PRIVATE_MEDIA_BYTES ||
            createHash('sha256').update(media.bytes).digest('hex') !== scope.sourceSha256 :
            process.env.MKETY_STUDIO_LARGE_ANALYSIS_ENABLED !== 'true' || media.sha256 !== scope.sourceSha256 ||
            !Number.isSafeInteger(media.byteLength) || media.byteLength <= MAX_PRIVATE_MEDIA_BYTES || media.byteLength > 96_000_000)) {
        if ('stream' in media) await media.stream.cancel().catch(() => {});
        throw unavailable();
      }

      let accessToken: string;
      try { accessToken = await token('write', signal); }
      catch (error) { if ('stream' in media) await media.stream.cancel().catch(() => {}); throw error; }
      const url = new URL(base + '/Videos');
      url.searchParams.set('accessToken', accessToken);
      url.searchParams.set('name', 'studio-' + scope.sourceSha256.slice(0, 16));
      url.searchParams.set('privacy', 'Private');
      url.searchParams.set('externalId', key);
      url.searchParams.set('fileName', scope.preset === 'standard-audio' ? 'source.wav' : 'source.mp4');
      const headers: Record<string, string> = { Accept: 'application/json' };
      let body: BodyInit;
      let duplex: 'half' | undefined;
      if ('stream' in media) {
        const multipart = studioVerifiedVideoMultipart(media.stream, media, signal);
        headers['Content-Type'] = multipart.contentType;
        headers['Content-Length'] = String(multipart.contentLength);
        body = multipart.body as unknown as BodyInit;
        duplex = 'half';
      } else {
        const fileBytes = new ArrayBuffer(media.bytes.byteLength);
        new Uint8Array(fileBytes).set(media.bytes);
        const form = new FormData();
        form.append('file', new Blob([fileBytes], { type: media.contentType }),
          scope.preset === 'standard-audio' ? 'source.wav' : 'source.mp4');
        body = form;
      }
      const init: RequestInit & { duplex?: 'half' } = {
        method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', signal, headers, body,
        ...(duplex ? { duplex } : {}),
      };
      const response = await fetcher(url, init);
      if (response.status !== 200 && response.status !== 202) {
        await response.body?.cancel().catch(() => {});
        throw unavailable();
      }
      const result = uploadResponse.parse(await json(response, signal, 64_000));
      return result.id;
    },
    /** Compatible with advanceVideoIndex.poll. Only a processed, bounded index
     * is returned; provider identity/faces are discarded by the normalizer.
     */
    async poll(scope: VideoIndexScope, rawProviderId: string, signal: AbortSignal) {
      if (scope.product !== 'studio') throw unavailable();
      const id = providerId.parse(rawProviderId);
      const accessToken = await token('read', signal);
      const url = new URL(base + '/Videos/' + encodeURIComponent(id) + '/Index');
      url.searchParams.set('accessToken', accessToken);
      const response = await fetcher(url, {
        method: 'GET',
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal,
        headers: { Accept: 'application/json' },
      });
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        throw unavailable();
      }
      const raw = await json(response, signal);
      const state = indexResponse.parse(raw).state.toLowerCase();
      if (state === 'failed' || state === 'quarantined') return { state: 'failed' as const };
      if (state !== 'processed') return { state: 'pending' as const };
      return {
        state: 'completed' as const,
        evidence: normalizeVideoIndexerEvidence(raw, scope),
      };
    },
  };
}

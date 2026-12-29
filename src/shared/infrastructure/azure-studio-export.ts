import { z } from 'zod';
import { createHash } from 'node:crypto';

import { type ArtifactRevision, privateArtifactKey } from './private-artifacts';
import { STUDIO_EXPORT_PLAN_BYTES, STUDIO_V2_BLOCK_BYTES, studioLargeMediaBlock, studioLargeMediaManifest } from './studio-large-media-plan';
import { verifyStudioStagedStream } from './studio-staged-verification';
import type { StudioExportBlockStager } from '../media/studio-export-staging';

type Config = { account: string; container: string; fetcher?: typeof fetch };
type Target = { revision: ArtifactRevision; authorize(signal: AbortSignal): Promise<void> };
type Token = (signal: AbortSignal) => Promise<string>;
const versionIdSchema = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/);
const unavailable = () => new Error('Studio export storage unavailable.');

function exportBlob(config: Config, target: Target) {
  if (!/^[a-z0-9]{3,24}$/.test(config.account) ||
      !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(config.container) ||
      target.revision.product !== 'studio') throw unavailable();
  return new URL(`https://${config.account}.blob.core.windows.net/${config.container}/${privateArtifactKey(target.revision)}`);
}

function request({ fetcher = fetch }: Config, { authorize }: Target, token: Token) {
  return async (url: URL, options: RequestInit, signal: AbortSignal) => {
    signal.throwIfAborted();
    const authorization = await token(signal);
    signal.throwIfAborted();
    await authorize(signal);
    signal.throwIfAborted();
    const headers = new Headers(options.headers);
    headers.set('Authorization', `Bearer ${authorization}`);
    headers.set('x-ms-version', '2023-11-03');
    headers.set('x-ms-date', new Date().toUTCString());
    return fetcher(url, { ...options, headers, signal, cache: 'no-store', redirect: 'error', credentials: 'omit' });
  };
}

function manifestForExport(raw: unknown) {
  const manifest = studioLargeMediaManifest.parse(raw);
  if (manifest.byteLength > STUDIO_EXPORT_PLAN_BYTES) throw unavailable();
  return manifest;
}

/** Positive evidence only; a failed or absent read never authorizes a retry or quota release. */
export async function verifyAzureStudioExport(config: Config & { getReadToken: Token },
  target: Target & { attemptId: string; versionId?: string; manifest: unknown }, signal: AbortSignal) {
  const attempt = z.uuid().parse(target.attemptId);
  const manifest = manifestForExport(target.manifest);
  const revision = { ...target.revision };
  const url = exportBlob(config, { ...target, revision });
  const read = request(config, target, config.getReadToken);
  let candidate = target.versionId;
  if (candidate === undefined) {
    const head = await read(new URL(url), { method: 'HEAD' }, signal);
    await head.body?.cancel().catch(() => {});
    if (head.status !== 200 || head.headers.get('x-ms-meta-mketyattempt') !== attempt) throw unavailable();
    candidate = versionIdSchema.parse(head.headers.get('x-ms-version-id'));
  }
  const versionId = versionIdSchema.parse(candidate);
  url.searchParams.set('versionid', versionId);
  const response = await read(url, { method: 'GET', headers: { 'Accept-Encoding': 'identity' } }, signal);
  if (response.status !== 200 || !response.body || response.headers.get('x-ms-version-id') !== versionId ||
      response.headers.get('x-ms-meta-mketyattempt') !== attempt ||
      response.headers.get('content-length') !== String(manifest.byteLength) ||
      response.headers.get('content-type') !== manifest.contentType || response.headers.has('content-range') ||
      response.headers.has('content-encoding')) {
    await response.body?.cancel().catch(() => {});
    throw unavailable();
  }
  await verifyStudioStagedStream(response.body, manifest.byteLength, manifest, signal);
  signal.throwIfAborted();
  await target.authorize(signal);
  signal.throwIfAborted();
  return { revision, versionId, manifest };
}

/** The caller must persist its attempt and reserve scratch/storage before staging, then persist the
 * exact manifest before committing. A successful commit does not mark an artifact ready. */
export function createAzureStudioExportSink(config: Config & { getWriteToken: Token },
  target: Target & { attemptId: string; maxBytes: number }) {
  const attempt = z.uuid().parse(target.attemptId);
  const { maxBytes } = target;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > STUDIO_EXPORT_PLAN_BYTES) throw unavailable();
  const blob = exportBlob(config, target);
  const write = request(config, target, config.getWriteToken);
  const accepted: { sha256: string; length: number }[] = [];
  const digest = createHash('sha256');
  const blockId = (index: number) => Buffer.from(`${attempt}:${String(index).padStart(4, '0')}`).toString('base64');
  let phase: 'staging' | 'busy' | 'closed' = 'staging';
  const stageBlock: StudioExportBlockStager = async ({ index, bytes, sha256 }, signal) => {
    const available = Math.min(STUDIO_V2_BLOCK_BYTES, maxBytes - index * STUDIO_V2_BLOCK_BYTES);
    if (phase !== 'staging' || index !== accepted.length || bytes.byteLength < 1 || bytes.byteLength > available ||
        (index > 0 && accepted[index - 1]?.length !== STUDIO_V2_BLOCK_BYTES)) throw unavailable();
    const body = new Uint8Array(bytes);
    if (createHash('sha256').update(body).digest('hex') !== sha256) throw unavailable();
    const url = new URL(blob);
    url.search = new URLSearchParams({ comp: 'block', blockid: blockId(index) }).toString();
    phase = 'busy';
    try {
      const response = await write(url, { method: 'PUT', body, headers: {
        'Content-Type': 'application/octet-stream', 'Content-MD5': createHash('md5').update(body).digest('base64'),
      } }, signal);
      await response.body?.cancel().catch(() => {});
      signal.throwIfAborted();
      if (response.status !== 201) throw unavailable();
      digest.update(body);
      accepted.push({ length: body.length, sha256 });
      phase = 'staging';
    } catch (error) {
      phase = 'closed';
      throw error;
    }
  };
  return { stageBlock, async commit(raw: unknown, signal: AbortSignal) {
    const manifest = manifestForExport(raw);
    if (phase !== 'staging' || manifest.byteLength > maxBytes || accepted.length !== manifest.chunkSha256.length ||
        accepted.some(({ length, sha256 }, index) => sha256 !== manifest.chunkSha256[index] ||
          length !== studioLargeMediaBlock(manifest.byteLength, index).length) ||
        digest.copy().digest('hex') !== manifest.sha256) throw unavailable();
    const url = new URL(blob);
    url.searchParams.set('comp', 'blocklist');
    phase = 'closed';
    const response = await write(url, { method: 'PUT', headers: {
      'Content-Type': 'application/xml', 'x-ms-blob-content-type': manifest.contentType,
      'x-ms-meta-mketyattempt': attempt, 'If-None-Match': '*',
    }, body: `<BlockList>${accepted.map((_, index) => `<Uncommitted>${blockId(index)}</Uncommitted>`).join('')}</BlockList>` }, signal);
    await response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    if (response.status !== 201) throw unavailable();
    return versionIdSchema.parse(response.headers.get('x-ms-version-id'));
  } };
}

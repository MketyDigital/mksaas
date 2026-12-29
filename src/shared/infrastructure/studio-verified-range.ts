import { createHash } from 'node:crypto';

import { type PrivateArtifact, privateArtifactKey } from './private-artifacts';
import { readPrivateObject } from './read-private-object';
import { STUDIO_V2_BLOCK_BYTES, studioLargeMediaBlock, studioLargeMediaManifest, type StudioLargeMediaManifest } from './studio-large-media-plan';

export function parseStudioMediaRange(header: string | null, byteLength: number) {
  const match = /^bytes=(\d{0,11})-(\d{0,11})$/.exec(header ?? '');
  if (!match || (!match[1] && !match[2]) || !Number.isSafeInteger(byteLength) || byteLength < 1) return null;
  let start: number, end: number;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!suffix) return null;
    start = Math.max(0, byteLength - suffix);
    end = byteLength - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), byteLength - 1) : byteLength - 1;
  }
  if (start >= byteLength || end < start) return null;
  return { start, end };
}

export function studioVerifiedRange(header: string | null, byteLength: number) {
  const requested = parseStudioMediaRange(header, byteLength);
  if (!requested) return null;
  const { start, end } = requested;
  const blockIndex = Math.floor(start / STUDIO_V2_BLOCK_BYTES);
  const block = studioLargeMediaBlock(byteLength, blockIndex);
  return { start, end: Math.min(end, block.offset + block.length - 1), blockIndex, block };
}

/** Verify the complete aligned block against the persisted manifest before
 * returning the requested subset. The adapter never downloads the whole MP4. */
export async function readAzureStudioVerifiedRange(config: {
  account: string; container: string; artifact: PrivateArtifact; manifest: StudioLargeMediaManifest;
  range: NonNullable<ReturnType<typeof studioVerifiedRange>>;
  versionId?: string;
  getStorageToken(signal: AbortSignal): Promise<string>; fetcher?: typeof fetch;
}, signal: AbortSignal) {
  const { artifact } = config;
  const manifest = studioLargeMediaManifest.parse(config.manifest);
  const selected = config.range;
  const checked = studioVerifiedRange('bytes=' + selected.start + '-' + selected.end, artifact.byteLength);
  if (!checked || checked.blockIndex !== selected.blockIndex || checked.block.offset !== selected.block.offset ||
      checked.block.length !== selected.block.length || checked.end !== selected.end ||
      !/^[a-z0-9]{3,24}$/.test(config.account) ||
      !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(config.container) ||
      artifact.storage !== 'azure-blob' || artifact.revision.product !== 'studio' ||
      artifact.contentType !== 'video/mp4' || manifest.byteLength !== artifact.byteLength || manifest.sha256 !== artifact.sha256) {
    throw new Error('Studio media range unavailable.');
  }
  const { offset, length } = checked.block;
  const end = offset + length - 1;
  const token = await config.getStorageToken(signal);
  signal.throwIfAborted();
  const url = new URL('https://' + config.account + '.blob.core.windows.net/' + config.container + '/' + privateArtifactKey(artifact.revision));
  if (config.versionId !== undefined) {
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(config.versionId)) throw new Error('Studio media version unavailable.');
    url.searchParams.set('versionid', config.versionId);
  }
  const response = await (config.fetcher ?? fetch)(url.href, {
    method: 'GET', signal, cache: 'no-store', redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'x-ms-version': '2023-11-03', 'x-ms-date': new Date().toUTCString(),
      Range: 'bytes=' + offset + '-' + end, 'Accept-Encoding': 'identity' },
  });
  if (response.status !== 206 || !response.body || response.headers.has('content-encoding') ||
      (config.versionId !== undefined && response.headers.get('x-ms-version-id') !== config.versionId) ||
      response.headers.get('content-range') !== 'bytes ' + offset + '-' + end + '/' + manifest.byteLength ||
      response.headers.get('content-length') !== String(length)) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Studio media range unavailable.');
  }
  const bytes = await readPrivateObject(response.body, length, length, signal);
  if (bytes.byteLength !== length || createHash('sha256').update(new Uint8Array(bytes)).digest('hex') !== manifest.chunkSha256[checked.blockIndex]) {
    throw new Error('Studio media block checksum mismatch.');
  }
  signal.throwIfAborted();
  return bytes.slice(checked.start - offset, checked.end - offset + 1);
}

export function streamStudioVerifiedMedia(input: {
  start: number; end: number; byteLength: number; signal: AbortSignal;
  authorize(signal: AbortSignal): Promise<void>;
  read(range: NonNullable<ReturnType<typeof studioVerifiedRange>>, signal: AbortSignal): Promise<ArrayBuffer>;
}) {
  const cancelled = new AbortController();
  const transfer = AbortSignal.any([input.signal, cancelled.signal, AbortSignal.timeout(7_200_000)]);
  let offset = input.start;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const signal = AbortSignal.any([transfer, AbortSignal.timeout(24_000)]);
      try {
        signal.throwIfAborted();
        const range = studioVerifiedRange(`bytes=${offset}-${input.end}`, input.byteLength);
        if (!range) throw new Error('Studio download range unavailable.');
        await input.authorize(signal);
        signal.throwIfAborted();
        const bytes = await input.read(range, signal);
        if (bytes.byteLength !== range.end - range.start + 1) throw new Error('Studio download block incomplete.');
        await input.authorize(signal);
        signal.throwIfAborted();
        controller.enqueue(new Uint8Array(bytes));
        offset = range.end + 1;
        if (offset > input.end) controller.close();
      } catch {
        if (!cancelled.signal.aborted) controller.error(new Error('Studio download interrupted.'));
      }
    },
    cancel() { cancelled.abort(); },
  }, { highWaterMark: 0 });
}

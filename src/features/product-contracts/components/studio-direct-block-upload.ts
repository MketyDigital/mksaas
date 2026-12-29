import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

import { assertAzureStudioGrant, studioDirectBlockId, type StudioDirectUploadGrant } from '@/shared/infrastructure/studio-direct-upload';
import { studioLargeMediaBlock, studioLargeMediaManifest, type StudioLargeMediaManifest } from '@/shared/infrastructure/studio-large-media-plan';

// Providers implement this port. A successful commit only seals staging bytes.
// It does not create a trusted artifact or establish media rights.
export interface StudioDirectBlockTransport {
  stage(grant: StudioDirectUploadGrant, index: number, bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<void>;
  commit(grant: StudioDirectUploadGrant, blockCount: number, signal: AbortSignal): Promise<void>;
}

class StorageResponseError extends Error {
  readonly status: number;
  constructor(status: number) { super('Staging storage request unavailable.'); this.status = status; }
}

export function createAzureStudioBlockTransport(fetcher: typeof fetch = fetch): StudioDirectBlockTransport {
  async function put(grant: StudioDirectUploadGrant, query: Record<string, string>, body: BodyInit,
    headers: Record<string, string>, signal: AbortSignal) {
    const checked = assertAzureStudioGrant(grant);
    const url = new URL(checked.url);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    let response: Response;
    try {
      response = await fetcher(url, { method: 'PUT', body, signal, redirect: 'error', credentials: 'omit',
        cache: 'no-store', headers: { 'x-ms-version': '2023-11-03', ...headers } });
    } catch {
      signal.throwIfAborted();
      // Fetch errors may contain the bearer URL. Never surface them to logs.
      throw new StorageResponseError(0);
    }
    await response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    if (response.status !== 201) throw new StorageResponseError(response.status);
  }
  return {
    async stage(grant, index, bytes, signal) {
      await put(grant, { comp: 'block', blockid: studioDirectBlockId(index) }, bytes,
        { 'Content-Type': 'application/octet-stream' }, signal);
    },
    async commit(grant, blockCount, signal) {
      if (!Number.isInteger(blockCount) || blockCount < 1 || blockCount > 3750) throw new Error('Invalid block count.');
      const blocks = Array.from({ length: blockCount }, (_, index) => '<Latest>' + studioDirectBlockId(index) + '</Latest>').join('');
      await put(grant, { comp: 'blocklist' }, '<?xml version="1.0" encoding="utf-8"?><BlockList>' + blocks + '</BlockList>',
        { 'Content-Type': 'application/xml', 'x-ms-blob-content-type': 'video/mp4' }, signal);
    },
  };
}

async function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function retry<T>(operation: () => Promise<T>, signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try { return await operation(); } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof StorageResponseError) || attempt >= 3 ||
          ![0, 408, 429, 500, 502, 503, 504].includes(error.status)) throw error;
      await pause(250 * 2 ** attempt, signal);
    }
  }
}

/** Parallel bounded uploads. Checkpoints are hints for this exact session and
 * manifest. Storage may expire uncommitted blocks, so a rejected block list
 * restages once. The server must verify the entire sealed object independently. */
export async function uploadStudioDirect(input: {
  file: File; manifest: StudioLargeMediaManifest; grant: StudioDirectUploadGrant;
  signal: AbortSignal; transport: StudioDirectBlockTransport;
  completed?: readonly number[]; onBlock?: (index: number) => void;
}) {
  const { file, grant, signal, transport } = input;
  const manifest = studioLargeMediaManifest.parse(input.manifest);
  if (file.size !== manifest.byteLength || file.type !== manifest.contentType) throw new Error('Upload file changed.');
  const count = manifest.chunkSha256.length;
  const done = new Set((input.completed ?? []).filter(index => Number.isInteger(index) && index >= 0 && index < count));
  async function stageMissing() {
    const pending = Array.from({ length: count }, (_, index) => index).filter(index => !done.has(index));
    let cursor = 0;
    // Abort sibling requests when one worker fails and await all workers.
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    const worker = async () => {
      try {
        while (cursor < pending.length) {
          combined.throwIfAborted();
          const index = pending[cursor++]!;
          const { offset, length } = studioLargeMediaBlock(file.size, index);
          const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
          combined.throwIfAborted();
          if (bytes.byteLength !== length || bytesToHex(sha256(bytes)) !== manifest.chunkSha256[index]) throw new Error('Upload file changed.');
          await retry(() => transport.stage(grant, index, bytes, combined), combined);
          done.add(index);
          input.onBlock?.(index);
        }
      } catch (error) { controller.abort(); throw error; }
    };
    const results = await Promise.allSettled(Array.from({ length: Math.min(3, pending.length) }, worker));
    const failure = results.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  }
  await stageMissing();
  try { await retry(() => transport.commit(grant, count, signal), signal); } catch (error) {
    // Azure returns 400 for a missing/expired block list. A stale checkpoint
    // is never proof of storage contents. Restage only once.
    if (!(error instanceof StorageResponseError) || error.status !== 400 || !input.completed?.length) throw error;
    done.clear();
    await stageMissing();
    await retry(() => transport.commit(grant, count, signal), signal);
  }
  signal.throwIfAborted();
  return { sessionId: grant.sessionId, status: 'staged' as const };
}

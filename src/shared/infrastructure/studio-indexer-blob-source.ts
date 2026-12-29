import { z } from 'zod';
import { createHash } from 'node:crypto';

import { type ArtifactRevision, type PrivateArtifact, privateArtifactKey } from './private-artifacts';
import { studioLargeMediaBlock, studioLargeMediaManifest } from './studio-large-media-plan';
import { verifyStudioStagedStream } from './studio-staged-verification';

const unavailable = () => new Error('Studio Indexer blob source unavailable.');
type Storage = { account: string; container: string };

export type StudioIndexerBlobSource = {
  kind: 'managed-blob';
  revision: Readonly<ArtifactRevision>;
  storage: Readonly<Storage>;
  byteLength: number;
  sha256: string;
  contentType: 'video/mp4';
  versionId: string;
};

function blobAddress(storage: Storage, revision: ArtifactRevision, alias: boolean): URL {
  if (!/^[a-z0-9]{3,24}$/.test(storage.account) ||
      !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/.test(storage.container) ||
      revision.product !== 'studio') throw unavailable();
  return new URL(`https://${storage.account}.blob.core.windows.net/${storage.container}/${privateArtifactKey(revision)}${alias ? '.mp4' : ''}`);
}

function requireVersion(versionId: string | null): string {
  if (typeof versionId !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(versionId)) throw unavailable();
  return versionId;
}

export function studioIndexerBlobUrl(storage: Storage, revision: ArtifactRevision, versionId: string): URL {
  const url = blobAddress(storage, revision, true);
  url.searchParams.set('versionid', requireVersion(versionId));
  return url;
}

type BlobConfig = {
  storage: Storage;
  getStorageToken(signal: AbortSignal): Promise<string>;
  fetcher?: typeof fetch;
};
type BlobInput = {
  artifact: PrivateArtifact;
  manifest: unknown;
  manifestSha256: string;
  authorizeCurrentLeaseAndSource(signal: AbortSignal): Promise<void>;
};

function sourceEvidence(input: BlobInput) {
  const artifact = { ...input.artifact, revision: { ...input.artifact.revision } };
  const parsed = studioLargeMediaManifest.safeParse(input.manifest);
  if (!parsed.success || artifact.storage !== 'azure-blob' || artifact.contentType !== 'video/mp4' ||
      artifact.sha256 !== parsed.data.sha256 || artifact.byteLength !== parsed.data.byteLength ||
      createHash('sha256').update(JSON.stringify(parsed.data)).digest('hex') !== input.manifestSha256) throw unavailable();
  return { artifact, manifest: parsed.data };
}

/** Run under a bounded worker lease, never in the provider-submit request. */
export async function verifyStudioIndexerBlobSource(config: BlobConfig, input: BlobInput & {
  versionId: string;
  attemptId?: string;
}, signal: AbortSignal): Promise<StudioIndexerBlobSource> {
  const { artifact, manifest } = sourceEvidence(input);
  const storage = { ...config.storage };
  const versionId = input.versionId;
  const attempt = input.attemptId === undefined ? undefined : z.uuid().parse(input.attemptId);
  const url = studioIndexerBlobUrl(storage, artifact.revision, versionId);
  signal.throwIfAborted();
  const token = await config.getStorageToken(signal);
  signal.throwIfAborted();
  await input.authorizeCurrentLeaseAndSource(signal);
  signal.throwIfAborted();
  const response = await (config.fetcher ?? fetch)(url, {
    method: 'GET', signal, redirect: 'error', cache: 'no-store', credentials: 'omit',
    headers: {
      Authorization: `Bearer ${token}`, 'x-ms-version': '2023-11-03', 'x-ms-date': new Date().toUTCString(),
      'Accept-Encoding': 'identity',
    },
  });
  if (response.status !== 200 || !response.body || response.headers.get('x-ms-version-id') !== versionId ||
      (attempt !== undefined && response.headers.get('x-ms-meta-mketyattempt') !== attempt) ||
      response.headers.get('content-length') !== String(artifact.byteLength) ||
      response.headers.get('content-type') !== 'video/mp4' || response.headers.has('content-range') ||
      response.headers.has('content-encoding')) {
    await response.body?.cancel().catch(() => {});
    throw unavailable();
  }
  await verifyStudioStagedStream(response.body, artifact.byteLength, manifest, signal);
  signal.throwIfAborted();
  await input.authorizeCurrentLeaseAndSource(signal);
  signal.throwIfAborted();
  return { kind: 'managed-blob', storage, revision: artifact.revision, byteLength: artifact.byteLength,
    sha256: artifact.sha256, contentType: 'video/mp4', versionId };
}

/** The caller must hold a durable preparation lease and reserve alias storage before calling. */
export async function prepareStudioIndexerBlobSource(config: BlobConfig & {
  canonicalContainer: string;
  getCanonicalReadToken(signal: AbortSignal): Promise<string>;
}, input: BlobInput & { attemptId: string }, leaseSignal: AbortSignal): Promise<StudioIndexerBlobSource> {
  const attempt = z.uuid().parse(input.attemptId);
  const signal = AbortSignal.any([leaseSignal, AbortSignal.timeout(15 * 60_000)]);
  const { artifact, manifest } = sourceEvidence(input);
  const storage = { ...config.storage };
  if (storage.container === config.canonicalContainer) throw unavailable();
  const alias = blobAddress(storage, artifact.revision, true);
  const canonical = blobAddress({ ...storage, container: config.canonicalContainer }, artifact.revision, false);
  const fetcher = config.fetcher ?? fetch;
  const proofInput = { artifact, manifest, manifestSha256: input.manifestSha256,
    authorizeCurrentLeaseAndSource: input.authorizeCurrentLeaseAndSource };
  const tokens = new Map<boolean, { value: string; validUntil: number }>();
  async function tokenFor(canonicalRead: boolean) {
    const cached = tokens.get(canonicalRead);
    if (cached && Date.now() < cached.validUntil) return cached.value;
    const value = await (canonicalRead ? config.getCanonicalReadToken(signal) : config.getStorageToken(signal));
    tokens.set(canonicalRead, { value, validUntil: Date.now() + 60_000 });
    return value;
  }
  const verify = (versionId: string | null) => verifyStudioIndexerBlobSource({
    storage, fetcher, getStorageToken: () => tokenFor(false),
  }, { ...proofInput, attemptId: attempt, versionId: requireVersion(versionId) }, signal);

  async function authorizeRequest(method: 'HEAD' | 'PUT', canonicalRead: boolean, headers: Record<string, string> = {}, body?: string): Promise<RequestInit> {
    signal.throwIfAborted();
    const token = await tokenFor(canonicalRead);
    signal.throwIfAborted();
    await input.authorizeCurrentLeaseAndSource(signal);
    signal.throwIfAborted();
    return { method, body, signal, redirect: 'error', cache: 'no-store', credentials: 'omit',
      headers: { Authorization: `Bearer ${token}`, 'x-ms-version': '2023-11-03', 'x-ms-date': new Date().toUTCString(), ...headers } };
  }

  async function request(url: URL, method: 'HEAD' | 'PUT', canonicalRead: boolean, headers?: Record<string, string>) {
    return fetcher(url, await authorizeRequest(method, canonicalRead, headers));
  }

  async function observeAlias() {
    const response = await request(alias, 'HEAD', false);
    await response.body?.cancel().catch(() => {});
    return response;
  }
  function verifyAttempt(response: Response) {
    if (response.status !== 200 || response.headers.get('x-ms-meta-mketyattempt') !== attempt) throw unavailable();
    return verify(response.headers.get('x-ms-version-id'));
  }

  const existing = await observeAlias();
  if (existing.status === 200) return verifyAttempt(existing);
  if (existing.status !== 404 || existing.headers.get('x-ms-error-code') !== 'BlobNotFound') throw unavailable();

  const source = await request(new URL(canonical), 'HEAD', true);
  await source.body?.cancel().catch(() => {});
  if (source.status !== 200 || source.headers.get('content-length') !== String(artifact.byteLength) ||
      source.headers.get('content-type') !== 'video/mp4' || source.headers.has('content-encoding')) throw unavailable();
  canonical.searchParams.set('versionid', requireVersion(source.headers.get('x-ms-version-id')));

  // Attempts stage different block IDs so a stale worker cannot replace a newer worker's staged bytes.
  const blocks: string[] = [];
  for (let index = 0; index < manifest.chunkSha256.length; index++) {
    const { offset, length } = studioLargeMediaBlock(artifact.byteLength, index);
    const id = Buffer.from(`${attempt}:${String(index).padStart(4, '0')}`).toString('base64');
    const target = new URL(alias);
    target.search = new URLSearchParams({ comp: 'block', blockid: id }).toString();
    signal.throwIfAborted();
    const readToken = await tokenFor(true);
    const staged = await request(target, 'PUT', false, {
      'Content-Length': '0', 'x-ms-copy-source': canonical.href,
      'x-ms-copy-source-authorization': `Bearer ${readToken}`, 'x-ms-source-range': `bytes=${offset}-${offset + length - 1}`,
    });
    await staged.body?.cancel().catch(() => {});
    if (staged.status !== 201) throw unavailable();
    blocks.push(id);
  }
  const target = new URL(alias);
  target.searchParams.set('comp', 'blocklist');
  const commitRequest = await authorizeRequest('PUT', false, {
    'Content-Type': 'application/xml', 'x-ms-blob-content-type': 'video/mp4', 'If-None-Match': '*',
    'x-ms-meta-mketyattempt': attempt,
  }, `<BlockList>${blocks.map(id => `<Uncommitted>${id}</Uncommitted>`).join('')}</BlockList>`);
  signal.throwIfAborted();
  let committed: Response | undefined;
  try {
    committed = await fetcher(target, commitRequest);
  } catch (error) {
    // Fetch transport errors can lose the receipt after Azure committed the blocks.
    if (!(error instanceof TypeError)) throw error;
    signal.throwIfAborted();
  }
  await committed?.body?.cancel().catch(() => {});
  const versionId = committed?.headers.get('x-ms-version-id');
  if (committed?.status === 201 && versionId) return verify(versionId);
  if (!committed || committed.status === 201 || committed.status === 409 ||
      committed.status === 412 || committed.status >= 500) return verifyAttempt(await observeAlias());
  throw unavailable();
}

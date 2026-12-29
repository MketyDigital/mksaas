import { and, eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';

import type { Database } from '@/shared/db';
import { studioLargeUploadSessions } from '@/shared/db/schema';
import type { PrivateArtifact } from '@/shared/infrastructure/private-artifacts';
import { studioLargeMediaBlock, studioLargeMediaManifest } from '@/shared/infrastructure/studio-large-media-plan';
import { readAzureStudioVerifiedRange } from '@/shared/infrastructure/studio-verified-range';
import { readStudioMp4ProbeMetadata } from '@/shared/media/studio-mp4-probe-metadata';

const unavailable = () => new Error('Studio private probe source unavailable.');

type Source = {
  artifact: PrivateArtifact;
  contractId: string;
  authorizeCurrentLeaseAndSource(signal: AbortSignal): Promise<void>;
  signal: AbortSignal;
};

/** Internal CPU-worker input only; metadata is not a durable probe result. */
export function createStudioPrivateProbeSource(config: {
  database: Database;
  account: string;
  container: string;
  getStorageToken(signal: AbortSignal): Promise<string>;
  fetcher?: typeof fetch;
}) {
  async function open({ artifact, contractId, authorizeCurrentLeaseAndSource, signal: requestSignal }: Source) {
    if (artifact.storage !== 'azure-blob' || artifact.contentType !== 'video/mp4' || artifact.revision.product !== 'studio') {
      throw unavailable();
    }
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(60_000)]);
    async function authorize(stop: AbortSignal) {
      stop.throwIfAborted();
      await authorizeCurrentLeaseAndSource(stop);
      stop.throwIfAborted();
    }
    await authorize(signal);
    const { artifactId, tenantId, projectId } = artifact.revision;
    const [session, ambiguous] = await config.database.select({
      manifest: studioLargeUploadSessions.manifest,
      manifestSha256: studioLargeUploadSessions.manifestSha256,
      byteLength: studioLargeUploadSessions.byteLength,
    }).from(studioLargeUploadSessions).where(and(
      eq(studioLargeUploadSessions.contractId, contractId), eq(studioLargeUploadSessions.tenantId, tenantId),
      eq(studioLargeUploadSessions.projectId, projectId), eq(studioLargeUploadSessions.artifactId, artifactId),
      eq(studioLargeUploadSessions.status, 'promoted'),
    )).limit(2);
    if (!session || ambiguous || session.byteLength !== artifact.byteLength) throw unavailable();
    const parsed = studioLargeMediaManifest.safeParse(session.manifest);
    if (!parsed.success) throw unavailable();
    const manifest = parsed.data;
    if (manifest.byteLength !== artifact.byteLength || manifest.sha256 !== artifact.sha256 ||
        createHash('sha256').update(JSON.stringify(manifest)).digest('hex') !== session.manifestSha256) throw unavailable();

    return {
      byteLength: artifact.byteLength, signal,
      async readVerifiedBlock(blockIndex: number, requestSignal: AbortSignal) {
        const stop = AbortSignal.any([signal, requestSignal]);
        await authorize(stop);
        const block = studioLargeMediaBlock(artifact.byteLength, blockIndex);
        const bytes = await readAzureStudioVerifiedRange({
          ...config, artifact, manifest,
          range: { start: block.offset, end: block.offset + block.length - 1, blockIndex, block },
        }, stop);
        await authorize(stop);
        return new Uint8Array(bytes);
      },
      authorize,
    };
  }
  return Object.assign(async (input: Source) => {
    const source = await open(input);
    const metadata = await readStudioMp4ProbeMetadata(source);
    await source.authorize(source.signal);
    return metadata;
  }, { open });
}

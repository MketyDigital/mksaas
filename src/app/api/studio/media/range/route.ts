import { and, eq, sql } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { createHash } from 'node:crypto';

import { createProductContractService } from '@/features/product-contracts/server/service';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { createStudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { sharedJobs, studioCpuRenderPlans, studioLargeUploadSessions } from '@/shared/db/schema';
import { createAzureStorageTokenSource } from '@/shared/infrastructure/azure-storage-identity';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';
import { studioLargeMediaManifest } from '@/shared/infrastructure/studio-large-media-plan';
import { parseStudioMediaRange, readAzureStudioVerifiedRange, streamStudioVerifiedMedia, studioVerifiedRange } from '@/shared/infrastructure/studio-verified-range';

import { studioExportState } from '@/shared/media/studio-export-state';

const command = z.strictObject({ tenantId: z.uuid(), projectId: z.uuid(), engagementId: z.uuid(), contractId: z.uuid(), artifactId: z.uuid(), download: z.literal('1').optional() });
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin', 'Accept-Ranges': 'bytes' };
const unavailable = () => new Response(null, { status: 404, headers });
declare const FixedLengthStream: undefined | (new (length: number) => TransformStream<Uint8Array, Uint8Array>);
export const maxDuration = 30;

export function GET(request: NextRequest) {
  return serveStudioMedia(request, false);
}

export function HEAD(request: NextRequest) {
  return serveStudioMedia(request, true);
}

async function serveStudioMedia(request: NextRequest, headOnly: boolean) {
  if (process.env.MKETY_STUDIO_MEDIA_DELIVERY_ENABLED !== 'true' ||
      process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED !== 'true' || process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' ||
      request.nextUrl.origin !== studioOrigin || request.headers.get('sec-fetch-site') !== 'same-origin' ||
      !request.cookies.get(studioCookie)?.value) return unavailable();
  try {
    const { download, ...ids } = command.parse(Object.fromEntries(request.nextUrl.searchParams));
    if ((download ? process.env.MKETY_STUDIO_STREAM_DOWNLOAD_ENABLED : process.env.MKETY_STUDIO_RANGE_MEDIA_ENABLED) !== 'true') return unavailable();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(24_000)]);
    const result = await withRequestDatabase(async database => {
      const scope = { product: 'studio' as const, tenantId: ids.tenantId, projectId: ids.projectId };
      const contract = { productKey: 'studio' as const, tenantId: ids.tenantId, engagementId: ids.engagementId };
      const entitlement = await createProductContractService(database).access(contract, ids.contractId);
      if (!entitlement?.capabilities.includes('media-delivery')) return unavailable();
      const authorize = () => createStudioWorkAuthorizer({ database, request })({ scope, contract, contractId: ids.contractId,
        capability: 'media-delivery', rateVersion: entitlement.rateVersion, artifactIds: [ids.artifactId] });
      await authorize();
      const artifact = await createPostgresArtifactIndex(database).findReady(scope, ids.artifactId, signal);
      if (!artifact || artifact.storage !== 'azure-blob' || artifact.contentType !== 'video/mp4') return unavailable();
      const [session] = await database.select().from(studioLargeUploadSessions).where(and(
        eq(studioLargeUploadSessions.artifactId, ids.artifactId), eq(studioLargeUploadSessions.contractId, ids.contractId),
        eq(studioLargeUploadSessions.tenantId, ids.tenantId), eq(studioLargeUploadSessions.projectId, ids.projectId),
        eq(studioLargeUploadSessions.status, 'promoted'))).limit(1);
      let manifest, versionId: string | undefined;
      if (session) {
        manifest = studioLargeMediaManifest.parse(session.manifest);
        if (createHash('sha256').update(JSON.stringify(manifest)).digest('hex') !== session.manifestSha256) return unavailable();
      } else {
        if (process.env.MKETY_STUDIO_LARGE_EXPORT_ENABLED !== 'true') return unavailable();
        const [render] = await database.select({ state: studioCpuRenderPlans.exportState, job: sharedJobs.state })
          .from(studioCpuRenderPlans).innerJoin(sharedJobs, eq(sharedJobs.id, studioCpuRenderPlans.jobId))
          .where(and(eq(studioCpuRenderPlans.contractId, ids.contractId), eq(sharedJobs.tenantId, ids.tenantId),
            eq(sharedJobs.projectId, ids.projectId), eq(sharedJobs.product, 'studio'), eq(sharedJobs.operation, 'studio-cpu-render-v1'),
            sql`${studioCpuRenderPlans.exportState}->>'artifactId' = ${ids.artifactId}`)).limit(1);
        const state = studioExportState.safeParse(render?.state);
        if (!state.success || state.data.phase !== 'published' || render?.job.status !== 'completed' ||
            state.data.artifactId !== ids.artifactId || state.data.revisionId !== artifact.revision.revisionId) return unavailable();
        manifest = state.data.manifest; versionId = state.data.versionId;
      }
      if (manifest.sha256 !== artifact.sha256 || manifest.byteLength !== artifact.byteLength) return unavailable();
      const account = process.env.MKETY_SHARED_JOB_BLOB_ACCOUNT, container = process.env.MKETY_SHARED_JOB_BLOB_CONTAINER;
      if (!account || !container) return unavailable();
      const storage = { account, container, artifact, manifest, ...(versionId ? { versionId } : {}),
        getStorageToken: createAzureStorageTokenSource('MKETY_STUDIO_STORAGE', fetch, true) };
      const invalidRange = () => new Response(null, { status: 416, headers: { ...headers, 'Content-Range': 'bytes */' + artifact.byteLength } });
      const requested = request.headers.get('range');
      if (download) {
        const etag = '"' + artifact.sha256 + '"';
        const ifRange = request.headers.get('if-range');
        const partial = !headOnly && requested !== null && (ifRange === null || ifRange === etag);
        const selection = partial ? parseStudioMediaRange(requested, artifact.byteLength) : { start: 0, end: artifact.byteLength - 1 };
        if (!selection) return invalidRange();
        signal.throwIfAborted();
        const length = selection.end - selection.start + 1;
        const attachmentHeaders = { ...headers, ETag: etag,
          'Cache-Control': 'private, no-store, no-transform',
          'Content-Type': 'video/mp4', 'Content-Disposition': `attachment; filename="studio-${ids.artifactId}.mp4"`,
          'Content-Length': String(length),
          ...(partial ? { 'Content-Range': `bytes ${selection.start}-${selection.end}/${artifact.byteLength}` } : {}),
        };
        if (headOnly) return new Response(null, { headers: attachmentHeaders });
        const stream = streamStudioVerifiedMedia({ ...selection, byteLength: artifact.byteLength, signal: request.signal,
          read: (range, readSignal) => readAzureStudioVerifiedRange({ ...storage, range }, readSignal),
          // The admission database closes before streaming starts; each check owns a new client.
          authorize: checkSignal => withRequestDatabase(async fresh => {
            const access = await createProductContractService(fresh).access(contract, ids.contractId);
            if (!access?.capabilities.includes('media-delivery') || access.rateVersion !== entitlement.rateVersion) throw new Error('Studio download unavailable.');
            await createStudioWorkAuthorizer({ database: fresh, request })({ scope, contract, contractId: ids.contractId,
              capability: 'media-delivery', rateVersion: access.rateVersion, artifactIds: [ids.artifactId] });
            const current = await createPostgresArtifactIndex(fresh).findReady(scope, ids.artifactId, checkSignal);
            if (!current || current.revision.revisionId !== artifact.revision.revisionId || current.sha256 !== artifact.sha256 ||
                current.storage !== artifact.storage || current.byteLength !== artifact.byteLength ||
                current.contentType !== artifact.contentType) throw new Error('Studio download unavailable.');
          }),
        });
        return () => {
          // Workers ignores a manually set Content-Length for generic streams.
          const body = typeof FixedLengthStream === 'function' ? stream.pipeThrough(new FixedLengthStream(length)) : stream;
          return new Response(body, { status: partial ? 206 : 200, headers: attachmentHeaders });
        };
      }
      const range = studioVerifiedRange(requested, artifact.byteLength);
      if (!range) return invalidRange();
      const bytes = headOnly ? null : await readAzureStudioVerifiedRange({ ...storage, range }, signal);
      if (bytes) await authorize();
      signal.throwIfAborted();
      return new Response(bytes, { status: 206, headers: { ...headers, 'Content-Type': 'video/mp4',
        'Content-Length': String(bytes?.byteLength ?? range.end - range.start + 1),
        'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + artifact.byteLength } });
    });
    return typeof result === 'function' ? result() : result;
  } catch { return unavailable(); }
}

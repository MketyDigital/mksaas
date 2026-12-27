import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { createProductContractService } from '@/features/product-contracts/server/service';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { createStudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { studioLargeUploadSessions } from '@/shared/db/schema';
import { createAzureStorageTokenSource } from '@/shared/infrastructure/azure-storage-identity';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';
import { studioLargeMediaManifest } from '@/shared/infrastructure/studio-large-media-plan';
import { readAzureStudioVerifiedRange, studioVerifiedRange } from '@/shared/infrastructure/studio-verified-range';

const command = z.strictObject({ tenantId: z.uuid(), projectId: z.uuid(), engagementId: z.uuid(), contractId: z.uuid(), artifactId: z.uuid() });
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin', 'Accept-Ranges': 'bytes' };
const unavailable = () => new Response(null, { status: 404, headers });
export const maxDuration = 30;

export async function GET(request: NextRequest) {
  if (process.env.MKETY_STUDIO_RANGE_MEDIA_ENABLED !== 'true' || process.env.MKETY_STUDIO_MEDIA_DELIVERY_ENABLED !== 'true' ||
      process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED !== 'true' || process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' ||
      request.nextUrl.origin !== studioOrigin || request.headers.get('sec-fetch-site') !== 'same-origin' ||
      !request.cookies.get(studioCookie)?.value) return unavailable();
  try {
    const ids = command.parse(Object.fromEntries(request.nextUrl.searchParams));
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(24_000)]);
    return await withRequestDatabase(async database => {
      const scope = { product: 'studio' as const, tenantId: ids.tenantId, projectId: ids.projectId };
      const contract = { productKey: 'studio' as const, tenantId: ids.tenantId, engagementId: ids.engagementId };
      const entitlement = await createProductContractService(database).access(contract, ids.contractId);
      if (!entitlement?.capabilities.includes('media-delivery')) return unavailable();
      const authorize = () => createStudioWorkAuthorizer({ database, request })({ scope, contract, contractId: ids.contractId,
        capability: 'media-delivery', rateVersion: entitlement.rateVersion, artifactIds: [ids.artifactId] });
      await authorize();
      const artifact = await createPostgresArtifactIndex(database).findReady(scope, ids.artifactId, signal);
      if (!artifact || artifact.contentType !== 'video/mp4') return unavailable();
      const [session] = await database.select().from(studioLargeUploadSessions).where(and(
        eq(studioLargeUploadSessions.artifactId, ids.artifactId), eq(studioLargeUploadSessions.contractId, ids.contractId),
        eq(studioLargeUploadSessions.tenantId, ids.tenantId), eq(studioLargeUploadSessions.projectId, ids.projectId),
        eq(studioLargeUploadSessions.status, 'promoted'))).limit(1);
      if (!session) return unavailable();
      const manifest = studioLargeMediaManifest.parse(session.manifest);
      if (createHash('sha256').update(JSON.stringify(manifest)).digest('hex') !== session.manifestSha256 ||
          manifest.sha256 !== artifact.sha256 || manifest.byteLength !== artifact.byteLength) return unavailable();
      const range = studioVerifiedRange(request.headers.get('range'), artifact.byteLength);
      if (!range) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': 'bytes */' + artifact.byteLength } });
      const account = process.env.MKETY_SHARED_JOB_BLOB_ACCOUNT, container = process.env.MKETY_SHARED_JOB_BLOB_CONTAINER;
      if (!account || !container) return unavailable();
      const bytes = await readAzureStudioVerifiedRange({ account, container, artifact, manifest, range,
        getStorageToken: createAzureStorageTokenSource('MKETY_STUDIO_STORAGE', fetch, true) }, signal);
      await authorize();
      signal.throwIfAborted();
      return new Response(bytes, { status: 206, headers: { ...headers, 'Content-Type': 'video/mp4',
        'Content-Length': String(bytes.byteLength), 'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + artifact.byteLength } });
    });
  } catch { return unavailable(); }
}

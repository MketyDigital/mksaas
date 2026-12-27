import type { NextRequest } from 'next/server';

import { createStudioPrivateMedia } from '@/features/ai-runtime/server/studio-private-media';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { reserveStudioUpload } from '@/features/product-contracts/server/studio-upload-admission';
import { createStudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';
import { verifyArtifactBytes } from '@/shared/infrastructure/private-artifacts';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { studioUploadBlockLength, studioUploadManifest } from '@/shared/infrastructure/studio-upload-manifest';
import { getSessionByToken } from '@/shared/lib/auth/repository';

export const maxDuration = 60;
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const unavailable = () => Response.json({ error: 'Studio resumable upload unavailable.' }, { status: 422, headers });

/** A block is never stored until its exact manifest and contract allowance
 * are pinned. Finalization verifies the entire committed blob before readiness. */
export async function POST(request: NextRequest) {
  if (process.env.MKETY_STUDIO_RESUMABLE_UPLOADS_ENABLED !== 'true' ||
      process.env.MKETY_STUDIO_UPLOADS_ENABLED !== 'true' || process.env.MKETY_STUDIO_PORTAL_ENABLED !== 'true' ||
      process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' || request.nextUrl.origin !== studioOrigin ||
      request.headers.get('origin') !== studioOrigin) return new Response(null, { status: 404, headers });
  const token = request.cookies.get(studioCookie)?.value;
  const raw = request.headers.get('x-studio-upload-manifest');
  const step = request.headers.get('x-studio-upload-step');
  if (!token || !raw || raw.length > 3800 || (step !== 'commit' && !/^(?:[0-9]|[1-3][0-9]|4[0-7])$/.test(step ?? ''))) return unavailable();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(step === 'commit' ? 55_000 : 24_000)]);
  try {
    const manifest = studioUploadManifest.parse(JSON.parse(raw));
    const contentType = request.headers.get('x-studio-content-type');
    return await withRequestDatabase(async database => {
      const session = await getSessionByToken(token, database, 'studio');
      if (!session) return unavailable();
      let bytes: ArrayBuffer | undefined;
      if (step !== 'commit') {
        const expected = studioUploadBlockLength(manifest, Number(step));
        const length = request.headers.get('content-length');
        if (!request.body || (length !== null && length !== String(expected))) return unavailable();
        bytes = await readPrivateObject(request.body, length === null ? undefined : expected, expected, signal);
        await verifyArtifactBytes({ byteLength: expected, sha256: manifest.chunkSha256[Number(step)]! }, bytes);
        if (Number(step) === 0 && contentType === 'video/mp4' &&
          (bytes.byteLength < 12 || new TextDecoder().decode(bytes.slice(4,8)) !== 'ftyp')) return unavailable();
      } else if (request.body || (request.headers.get('content-length') ?? '0') !== '0') return unavailable();
      const target = await reserveStudioUpload(database, session.user.id, {
        ...manifest, contentType, contractId: request.headers.get('x-studio-contract'),
        engagementId: request.headers.get('x-studio-engagement'), projectId: request.headers.get('x-studio-project'),
        operationKey: request.headers.get('x-studio-upload-key'),
      }, signal);
      const check = createStudioWorkAuthorizer({ database, request });
      const authorize = () => check({ scope: target.scope, contract: target.contract, contractId: target.contractId,
        capability: 'media-upload', rateVersion: target.rateVersion, artifactIds: [] });
      await authorize();
      const storage = createStudioPrivateMedia(database);
      await storage.prepare(signal);
      await authorize();
      if (!target.alreadyReady && bytes) {
        await storage.blocks.stage(target.artifact, manifest, Number(step), bytes, signal);
        await authorize();
        signal.throwIfAborted();
        return Response.json({ status: 'block-accepted', index: Number(step) }, { headers });
      }
      if (!target.alreadyReady) await storage.blocks.commit(target.artifact, manifest, signal);
      await storage.content.verify(target.artifact, signal);
      await authorize();
      // The immutable manifest pins block zero (including its MP4 header).
      // Full streaming digest verification precedes readiness.
      await createPostgresArtifactIndex(database).markReady(target.artifact, signal);
      await authorize();
      return Response.json({ artifactId: target.artifactId, status: 'awaiting-rights-review' }, { status: 201, headers });
    });
  } catch { return unavailable(); }
}

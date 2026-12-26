import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';

import { createStudioPrivateMedia } from '@/features/ai-runtime/server/studio-private-media';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { reserveStudioUpload } from '@/features/product-contracts/server/studio-upload-admission';
import { createStudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';
import { withRequestDatabase } from '@/shared/db/request';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { studioUploadByteLimit } from '@/shared/infrastructure/studio-upload-limits';
import { getSessionByToken } from '@/shared/lib/auth/repository';

export const maxDuration = 30;
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const unavailable = () => Response.json({ error: 'Studio upload unavailable or allowance exhausted.' }, { status: 422, headers });

export async function POST(request: NextRequest) {
  if (process.env.MKETY_STUDIO_UPLOADS_ENABLED !== 'true' || process.env.MKETY_STUDIO_PORTAL_ENABLED !== 'true' ||
    process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' || request.nextUrl.origin !== studioOrigin ||
    request.headers.get('origin') !== studioOrigin) return new Response(null, { status: 404, headers });
  const token = request.cookies.get(studioCookie)?.value;
  const body = request.body;
  if (!token || !body) return unavailable();
  const contentType = request.headers.get('content-type');
  if (!contentType || (!['image/png', 'audio/wav', 'audio/mpeg', 'audio/flac'].includes(contentType) && !(contentType === 'video/mp4' && process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED === 'true'))) return unavailable();
  const size = request.headers.get('content-length');
  const maxBytes = studioUploadByteLimit();
  if (size !== null && (!/^\d{1,8}$/.test(size) || Number(size) < 1 || Number(size) > maxBytes)) return unavailable();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(24_000)]);
  try {
    return await withRequestDatabase(async (database) => {
      const session = await getSessionByToken(token, database, 'studio');
      if (!session) return unavailable();
      const bytes = await readPrivateObject(body, size === null ? undefined : Number(size), size === null ? maxBytes : Number(size), signal);
      if (!bytes.byteLength || (size !== null && bytes.byteLength !== Number(size))) return unavailable();
      if(contentType==='video/mp4' && (bytes.byteLength<12 || new TextDecoder().decode(bytes.slice(4,8))!=='ftyp'))return unavailable();
      const target = await reserveStudioUpload(database, session.user.id, {
        contractId: request.headers.get('x-studio-contract'), engagementId: request.headers.get('x-studio-engagement'),
        projectId: request.headers.get('x-studio-project'), operationKey: request.headers.get('x-studio-upload-key'),
        byteLength: bytes.byteLength, sha256: createHash('sha256').update(new Uint8Array(bytes)).digest('hex'), contentType,
      }, signal);
      const check = createStudioWorkAuthorizer({ database, request });
      const authorize = () => check({ scope: target.scope, contract: target.contract, contractId: target.contractId,
        capability: 'media-upload', rateVersion: target.rateVersion, artifactIds: [] });
      await authorize();
      const storage = createStudioPrivateMedia(database);
      await storage.prepare(signal);
      await authorize();
      const result = await storage.uploads.uploadBuffered({ ...target.scope, idempotencyKey: target.key }, target.metadata, bytes, signal);
      if (result.artifactId !== target.artifactId) throw new Error('Upload revision mismatch.');
      await authorize();
      return Response.json({ artifactId: result.artifactId, status: 'awaiting-rights-review' }, { status: 201, headers });
    });
  } catch { return unavailable(); }
}

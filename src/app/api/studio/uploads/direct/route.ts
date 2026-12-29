import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { createStudioLargeUploadSession, issueStudioLargeUploadGrant, sealStudioLargeUpload } from '@/features/product-contracts/server/studio-large-upload-sessions';
import { withRequestDatabase } from '@/shared/db/request';
import { createAzureStorageTokenSource } from '@/shared/infrastructure/azure-storage-identity';
import { createAzureStudioStagingSigner } from '@/shared/infrastructure/azure-studio-direct-upload';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { studioDirectMediaEnabled } from '@/shared/infrastructure/studio-direct-upload';
import { STUDIO_V2_MAX_MANIFEST_BYTES, studioLargeMediaManifest } from '@/shared/infrastructure/studio-large-media-plan';
import { getSessionByToken } from '@/shared/lib/auth/repository';

export const maxDuration = 30;
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const scope = z.strictObject({ engagementId: z.uuid(), contractId: z.uuid(), projectId: z.uuid(), operationKey: z.uuid() });
const input = z.discriminatedUnion('action', [
  scope.extend({ action: z.literal('reserve'), manifest: studioLargeMediaManifest }),
  scope.extend({ action: z.literal('grant'), sessionId: z.uuid() }),
  scope.extend({ action: z.literal('seal'), sessionId: z.uuid() }),
]);

export async function POST(request: NextRequest) {
  const unavailable = () => Response.json({ error: 'Studio media upload unavailable.' }, { status: 422, headers });
  if (!studioDirectMediaEnabled() || process.env.MKETY_STUDIO_UPLOADS_ENABLED !== 'true' ||
      process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED !== 'true' || process.env.MKETY_STUDIO_PORTAL_ENABLED !== 'true' ||
      process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' || request.nextUrl.origin !== studioOrigin ||
      request.headers.get('origin') !== studioOrigin) return new Response(null, { status: 404, headers });
  const token = request.cookies.get(studioCookie)?.value;
  if (!token || !request.body || request.headers.get('content-type') !== 'application/json') return unavailable();
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(24_000)]);
  try {
    return await withRequestDatabase(async database => {
      const session = await getSessionByToken(token, database, 'studio');
      if (!session) return unavailable();
      const bytes = await readPrivateObject(request.body!, undefined, STUDIO_V2_MAX_MANIFEST_BYTES + 2048, signal);
      const command = input.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      const { engagementId, contractId, projectId, operationKey } = command;
      const target = { engagementId, contractId, projectId, operationKey };
      if (command.action === 'reserve') return Response.json(await createStudioLargeUploadSession(database, session.user.id, { ...target, manifest: command.manifest }, signal), { headers });
      if (command.action === 'seal') return Response.json(await sealStudioLargeUpload(database, session.user.id, { ...target, sessionId: command.sessionId }, signal), { status: 202, headers });
      const account = process.env.MKETY_SHARED_JOB_BLOB_ACCOUNT;
      const container = process.env.MKETY_STUDIO_STAGING_CONTAINER;
      const finalContainer = process.env.MKETY_SHARED_JOB_BLOB_CONTAINER;
      if (!account || !container || !finalContainer || container === finalContainer) return unavailable();
      const signer = createAzureStudioStagingSigner({ account, container,
        getStorageToken: createAzureStorageTokenSource('MKETY_STUDIO_STAGING', fetch, true) });
      const grant = await issueStudioLargeUploadGrant(database, session.user.id, target, command.sessionId, signer.sign, signal);
      return Response.json(grant, { headers });
    });
  } catch { return unavailable(); }
}

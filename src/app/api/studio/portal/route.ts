import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { readStudioPortal } from '@/features/product-contracts/server/studio-portal';
import { withRequestDatabase } from '@/shared/db/request';
import { studioDirectMediaEnabled } from '@/shared/infrastructure/studio-direct-upload';
import { getSessionByToken } from '@/shared/lib/auth/repository';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const unavailable = () => Response.json({ error: 'Studio portal unavailable.' }, { status: 404, headers });

export async function GET(request: NextRequest) {
  if (request.nextUrl.origin !== studioOrigin || process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' ||
    process.env.MKETY_STUDIO_PORTAL_ENABLED !== 'true') return unavailable();
  const token = request.cookies.get(studioCookie)?.value;
  if (!token) return Response.json({ error: 'Sign in to Studio.' }, { status: 401, headers });
  const contractId = request.nextUrl.searchParams.get('contractId');
  if (contractId !== null && !z.uuid().safeParse(contractId).success) return unavailable();
  try {
    return await withRequestDatabase(async (database) => {
      const session = await getSessionByToken(token, database, 'studio');
      if (!session) return Response.json({ error: 'Sign in to Studio.' }, { status: 401, headers });
      const result = await readStudioPortal(database, session.user.id, contractId ?? undefined);
      return result ? Response.json({ ...result, directMediaEnabled: studioDirectMediaEnabled(), uploadsEnabled: process.env.MKETY_STUDIO_UPLOADS_ENABLED === 'true', resumableUploadsEnabled: process.env.MKETY_STUDIO_RESUMABLE_UPLOADS_ENABLED === 'true', videoMediaEnabled: process.env.MKETY_STUDIO_VIDEO_MEDIA_ENABLED === 'true', videoRequestsEnabled: process.env.MKETY_STUDIO_VIDEO_REQUESTS_ENABLED === 'true' }, { headers }) : unavailable();
    });
  } catch { return unavailable(); }
}

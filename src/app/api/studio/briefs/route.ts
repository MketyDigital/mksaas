import type { NextRequest } from 'next/server';

import { createStudioBriefStore, studioBriefInput } from '@/features/product-contracts/server/studio-briefs';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { withRequestDatabase } from '@/shared/db/request';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { getSessionByToken } from '@/shared/lib/auth/repository';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const enabled = (request: NextRequest) => request.nextUrl.origin === studioOrigin &&
  process.env.MKETY_STUDIO_AUTH_ENABLED === 'true' && process.env.MKETY_STUDIO_PORTAL_ENABLED === 'true' &&
  process.env.MKETY_STUDIO_BRIEFS_ENABLED === 'true';
const unavailable = () => Response.json({ error: 'Studio brief unavailable.' }, { status: 404, headers });
const signin = () => Response.json({ error: 'Sign in to Studio.' }, { status: 401, headers });
export async function GET(request: NextRequest) {
  if (!enabled(request)) return unavailable();
  const token = request.cookies.get(studioCookie)?.value;
  if (!token) return signin();
  try {
    return await withRequestDatabase(async (database) => {
      const session = await getSessionByToken(token, database, 'studio');
      return session ? Response.json({ briefs: await createStudioBriefStore(database, session.user.id).list() }, { headers }) : signin();
    });
  } catch { return unavailable(); }
}
export async function POST(request: NextRequest) {
  if (!enabled(request) || request.headers.get('origin') !== studioOrigin ||
    request.headers.get('content-type')?.split(';')[0] !== 'application/json' || !request.body) return unavailable();
  const token = request.cookies.get(studioCookie)?.value;
  if (!token) return signin();
  try {
    const bytes = await readPrivateObject(request.body, undefined, 32_000, AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]));
    const input = studioBriefInput.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    return await withRequestDatabase(async (database) => {
      const session = await getSessionByToken(token, database, 'studio');
      if (!session) return signin();
      return Response.json({ brief: await createStudioBriefStore(database, session.user.id).submit(input) }, { status: 201, headers });
    });
  } catch { return Response.json({ error: 'Brief submission unavailable. Check the form or daily intake limit.' }, { status: 422, headers }); }
}

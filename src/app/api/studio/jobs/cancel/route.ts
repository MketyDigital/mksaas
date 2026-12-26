import type { NextRequest } from 'next/server';

import { createStudioMediaCancellation } from '@/features/ai-runtime/server/studio-media-cancellation';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { withRequestDatabase } from '@/shared/db/request';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const unavailable = () => Response.json({ error: 'Studio job unavailable.' }, { status: 404, headers });
export async function POST(request: NextRequest) {
  if (process.env.MKETY_STUDIO_JOB_CANCELLATION_ENABLED !== 'true' ||
    process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' || process.env.MKETY_STUDIO_PORTAL_ENABLED !== 'true' ||
    request.nextUrl.origin !== studioOrigin || request.headers.get('origin') !== studioOrigin ||
    !request.cookies.get(studioCookie)?.value ||
    request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json' || !request.body) return unavailable();
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]);
    const bytes = await readPrivateObject(request.body, undefined, 2048, signal);
    const input: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return await withRequestDatabase(async database => Response.json(
      await createStudioMediaCancellation(database, request)(input, signal), { headers }));
  } catch { return unavailable(); }
}

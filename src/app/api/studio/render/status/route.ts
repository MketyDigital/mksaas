import type { NextRequest } from 'next/server';

import { createStudioCpuRenderApi } from '@/features/ai-runtime/server/studio-cpu-render-api';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { withRequestDatabase } from '@/shared/db/request';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const unavailable = () => Response.json({ error: 'Studio render status unavailable.' }, { status: 404, headers });

/** Status only, separately disabled. POST avoids cross-origin GET and URL
 * disclosure of private identifiers. No queue submission or provider call. */
export async function POST(request: NextRequest) {
  if (process.env.MKETY_STUDIO_RENDER_STATUS_ENABLED !== 'true' ||
      process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' || process.env.MKETY_STUDIO_PORTAL_ENABLED !== 'true' ||
      request.nextUrl.origin !== studioOrigin || request.headers.get('origin') !== studioOrigin ||
      !request.cookies.get(studioCookie)?.value ||
      request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json' || !request.body) return unavailable();
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]);
    const body = await readPrivateObject(request.body, undefined, 2048, signal);
    const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as unknown;
    return await withRequestDatabase(async database => {
      const result = await createStudioCpuRenderApi({ database, request }).status(raw, signal);
      return Response.json(result, { headers });
    });
  } catch { return unavailable(); }
}

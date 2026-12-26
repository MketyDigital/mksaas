import type { NextRequest } from 'next/server';

import { createStudioMeteredAnalysis, studioAnalysisCommand } from '@/features/ai-runtime/server/studio-media-runtime';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { withRequestDatabase } from '@/shared/db/request';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const unavailable = () => Response.json({ error: 'Studio analysis unavailable.' }, { status: 404, headers });
/** Advance one durable analysis tick. Pending and reconciliation states never
 * disclose provider IDs or unverified evidence. */
export async function POST(request: NextRequest) {
  if (process.env.MKETY_STUDIO_ANALYSIS_PORTAL_ENABLED !== 'true' ||
    process.env.MKETY_STUDIO_VIDEO_ANALYSIS_ENABLED !== 'true' || process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' ||
    process.env.MKETY_STUDIO_PORTAL_ENABLED !== 'true' || request.nextUrl.origin !== studioOrigin ||
    request.headers.get('origin') !== studioOrigin || !request.cookies.get(studioCookie)?.value ||
    request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json' || !request.body) return unavailable();
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]);
    const bytes = await readPrivateObject(request.body, undefined, 8192, signal);
    const input = studioAnalysisCommand.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    return await withRequestDatabase(async database => {
      const run = await createStudioMeteredAnalysis(database, request, input);
      if (!run) return unavailable();
      return Response.json(await run(input, signal), { headers });
    });
  } catch { return unavailable(); }
}

import type { NextRequest } from 'next/server';

import { createStudioCpuRenderApi } from '@/features/ai-runtime/server/studio-cpu-render-api';
import { studioMediaTariff } from '@/features/ai-runtime/server/studio-media-runtime';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { withRequestDatabase } from '@/shared/db/request';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const unavailable = () => Response.json({ error: 'Studio render unavailable.' }, { status: 404, headers });
export async function POST(request: NextRequest) {
  if (process.env.MKETY_STUDIO_RENDER_SUBMIT_ENABLED !== 'true' ||
    process.env.MKETY_STUDIO_CPU_RENDER_ENABLED !== 'true' || process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' ||
    process.env.MKETY_STUDIO_PORTAL_ENABLED !== 'true' || request.nextUrl.origin !== studioOrigin ||
    request.headers.get('origin') !== studioOrigin || !request.cookies.get(studioCookie)?.value ||
    request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json' || !request.body) return unavailable();
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
    const bytes = await readPrivateObject(request.body, undefined, 8192, signal);
    const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return await withRequestDatabase(async database => {
      const api = createStudioCpuRenderApi({ database, request, async admit(plan, stop) {
        stop.throwIfAborted();
        const policy = await studioMediaTariff(database, plan.plan, 'cpu-render');
        if (!policy || policy.policy.kind !== 'cpu-render') throw new Error('Render tariff unavailable.');
      } });
      return Response.json(await api.submit(raw, signal), { status: 202, headers });
    });
  } catch { return unavailable(); }
}

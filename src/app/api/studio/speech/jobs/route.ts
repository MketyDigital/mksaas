import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { createStudioSpeechJobs } from '@/features/ai-runtime/server/studio-speech-jobs';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { withRequestDatabase } from '@/shared/db/request';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { getSessionByToken } from '@/shared/lib/auth/repository';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const unavailable = () => Response.json({ error: 'Studio speech job unavailable.' }, { status: 404, headers });
const action = z.enum(['submit', 'status', 'cancel']);

export async function POST(request: NextRequest) {
  if (process.env.MKETY_STUDIO_SPEECH_JOBS_ENABLED !== 'true' ||
    process.env.MKETY_STUDIO_SPEECH_ENABLED !== 'true' || process.env.MKETY_STUDIO_CAPABILITIES_ENABLED !== 'true' ||
    process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' || process.env.MKETY_STUDIO_PORTAL_ENABLED !== 'true' ||
    request.nextUrl.origin !== studioOrigin || request.headers.get('origin') !== studioOrigin ||
    request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json' || !request.body) return unavailable();
  const token = request.cookies.get(studioCookie)?.value;
  if (!token) return unavailable();
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
    const bytes = await readPrivateObject(request.body, undefined, 16_000, signal);
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as Record<string, unknown>;
    const verb = action.parse(body.action);
    const { action: _action, ...input } = body;
    void _action;
    return await withRequestDatabase(async database => {
      const session = await getSessionByToken(token, database, 'studio');
      if (!session) return unavailable();
      const service = createStudioSpeechJobs(database, request);
      const result = verb === 'submit' ? await service.submit(input, session.user.id, signal)
        : verb === 'status' ? await service.status(input, signal) : await service.cancel(input, signal);
      return Response.json(result, { status: verb === 'submit' ? 202 : 200, headers });
    });
  } catch { return unavailable(); }
}

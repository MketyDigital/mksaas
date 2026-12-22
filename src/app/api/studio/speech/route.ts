import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { createStudioApprovedRoutes } from '@/features/ai-runtime/server/studio-approved-routes';
import { createStudioCapabilityRuntime } from '@/features/ai-runtime/server/studio-capability-runtime';
import { createStudioPrivateMedia } from '@/features/ai-runtime/server/studio-private-media';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { withRequestDatabase } from '@/shared/db/request';

const base = { tenantId: z.uuid(), projectId: z.uuid(), engagementId: z.uuid(), contractId: z.uuid(),
  operationKey: z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/) };
const command = z.discriminatedUnion('capability', [
  z.strictObject({ ...base, capability: z.literal('speech-synthesis'), text: z.string().trim().min(1).max(2000),
    voice: z.string().regex(/^en-US-[A-Za-z]+Neural$/), format: z.enum(['wav','mp3']) }),
  z.strictObject({ ...base, capability: z.literal('transcription'), artifactId: z.uuid() }),
]);
const headers = { 'Cache-Control': 'private, no-store' };
const unavailable = () => Response.json({ error: 'Studio speech unavailable.' }, { status: 404, headers });
async function readBody(request: Request) {
  if (!request.body || request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let body = '', bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 16000) return null;
      body += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } catch { return null; }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
export async function POST(request: NextRequest) {
  if (process.env.MKETY_STUDIO_SPEECH_PORTAL_ENABLED !== 'true' ||
      process.env.MKETY_STUDIO_SPEECH_ENABLED !== 'true' ||
      process.env.MKETY_STUDIO_CAPABILITIES_ENABLED !== 'true' ||
      process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' || request.nextUrl.origin !== studioOrigin ||
      request.headers.get('origin') !== studioOrigin || !request.cookies.get(studioCookie)?.value) return unavailable();
  const parsed = command.safeParse(await readBody(request));
  if (!parsed.success) return Response.json({ error: 'Invalid speech request.' }, { status: 400, headers });
  const input = parsed.data;
  try {
    return await withRequestDatabase(async (database) => {
      const scope = { product: 'studio' as const, tenantId: input.tenantId, projectId: input.projectId };
      const storage = createStudioPrivateMedia(database);
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(24000)]);
      const select = createStudioApprovedRoutes(database, storage.media, storage);
      const run = createStudioCapabilityRuntime({ database, request, async selectRoute(...args) {
        const selected = await select(...args);
        if (!selected) return null;
        return { ...selected, async beforeDispatch() {
          await storage.prepare(signal);
          await selected.beforeDispatch?.();
          signal.throwIfAborted();
        } };
      } });
      const workScope = { ...scope, idempotencyKey: input.operationKey };
      const result = await run({ scope, engagementId: input.engagementId, contractId: input.contractId, signal,
        request: input.capability === 'speech-synthesis'
          ? { capability: input.capability, scope: workScope, text: input.text, voice: input.voice, locale: 'en-US', format: input.format }
          : { capability: input.capability, scope: workScope, artifactId: input.artifactId, locale: 'en-US' } });
      if (result.output.capability === 'speech-synthesis' && result.output.artifactIds.length === 1 &&
          z.uuid().safeParse(result.output.artifactIds[0]).success) {
        return Response.json({ artifactId: result.output.artifactIds[0], status: 'rights-review-required' }, { headers });
      }
      if (result.output.capability === 'transcription') return Response.json({ text: result.output.text, segments: result.output.segments }, { headers });
      return unavailable();
    });
  } catch { return unavailable(); }
}

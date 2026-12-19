import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { createStudioApprovedRoutes } from '@/features/ai-runtime/server/studio-approved-routes';
import { createStudioCapabilityRuntime } from '@/features/ai-runtime/server/studio-capability-runtime';
import { createStudioPrivateMedia } from '@/features/ai-runtime/server/studio-private-media';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { withRequestDatabase } from '@/shared/db/request';

const command = z.strictObject({
  tenantId: z.uuid(), projectId: z.uuid(), engagementId: z.uuid(), contractId: z.uuid(),
  operationKey: z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/),
  prompt: z.string().trim().min(1).max(8000),
  aspectRatio: z.enum(['1:1', '3:2', '2:3', '16:9', '9:16']),
});
const headers = { 'Cache-Control': 'private, no-store' };
const unavailable = () => Response.json({ error: 'Studio image unavailable.' }, { status: 404, headers });

async function readBody(request: Request) {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let body = '';
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 40_000) return null;
      body += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Explicit text-to-image endpoint. Never return private bytes or download
 * grants here: settled generation is not approval of usage/delivery rights.
 */
export async function POST(request: NextRequest) {
  if (process.env.MKETY_STUDIO_IMAGE_ENABLED !== 'true' ||
    process.env.MKETY_STUDIO_CAPABILITIES_ENABLED !== 'true' ||
    process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' || request.nextUrl.origin !== studioOrigin ||
    request.headers.get('origin') !== studioOrigin || !request.cookies.get(studioCookie)?.value) return unavailable();
  const parsed = command.safeParse(await readBody(request));
  if (!parsed.success) return Response.json({ error: 'Invalid Studio image request.' }, { status: 400, headers });
  const { tenantId, projectId, engagementId, contractId, operationKey, prompt, aspectRatio } = parsed.data;
  try {
    return await withRequestDatabase(async (database) => {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]);
      const scope = { product: 'studio' as const, tenantId, projectId };
      const storage = createStudioPrivateMedia(database);
      const select = createStudioApprovedRoutes(database, storage.media);
      const run = createStudioCapabilityRuntime({ database, request, async selectRoute(...args) {
        const selected = await select(...args);
        if (!selected) return null;
        // The runtime reaches this hook only after agreement and funding
        // admission. A failed preflight must release a not-dispatched hold.
        return { ...selected, async beforeDispatch() {
          await storage.prepare(signal);
          await selected.beforeDispatch?.();
          signal.throwIfAborted();
        } };
      } });
      const result = await run({ scope, engagementId, contractId, signal,
        request: { capability: 'image', scope: { ...scope, idempotencyKey: operationKey },
          prompt, aspectRatio, referenceArtifactIds: [] } });
      if (result.output.capability !== 'image' || result.output.artifactIds.length !== 1 ||
        !z.uuid().safeParse(result.output.artifactIds[0]).success) return unavailable();
      // Successful generation has settled, but the explicit grant is separate.
      return Response.json({ artifactId: result.output.artifactIds[0], status: 'rights-review-required' }, { headers });
    });
  } catch {
    return unavailable();
  }
}

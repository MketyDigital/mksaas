import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { deliverStudioMedia } from '@/features/ai-runtime/server/studio-media-delivery';
import { createStudioPrivateMedia } from '@/features/ai-runtime/server/studio-private-media';
import { createProductContractService } from '@/features/product-contracts/server/service';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { createStudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';
import { withRequestDatabase } from '@/shared/db/request';

const command = z.strictObject({ tenantId: z.uuid(), projectId: z.uuid(), engagementId: z.uuid(), contractId: z.uuid(), artifactId: z.uuid() });
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const unavailable = () => Response.json({ error: 'Studio media unavailable.' }, { status: 404, headers });

export const maxDuration = 120;
export async function POST(request: NextRequest) {
  if (process.env.MKETY_STUDIO_MEDIA_DELIVERY_ENABLED !== 'true' || process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' ||
    request.nextUrl.origin !== studioOrigin || request.headers.get('origin') !== studioOrigin ||
    !request.cookies.get(studioCookie)?.value) return unavailable();
  const reader = request.body?.getReader();
  if (!reader) return unavailable();
  let raw = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 2048) return unavailable();
      raw += decoder.decode(part.value, { stream: true });
    }
    raw += decoder.decode();
  } catch { return unavailable(); }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  try {
    const { tenantId, projectId, engagementId, contractId, artifactId } = command.parse(JSON.parse(raw));
    return await withRequestDatabase(async (database) => {
      const scope = { product: 'studio' as const, tenantId, projectId };
      const contract = { productKey: 'studio' as const, tenantId, engagementId };
      const entitlement = await createProductContractService(database).access(contract, contractId);
      if (!entitlement?.capabilities.includes('media-delivery')) return unavailable();
      const check = createStudioWorkAuthorizer({ database, request });
      const authorize = () => check({ contract, contractId, scope, capability: 'media-delivery',
        rateVersion: entitlement.rateVersion, artifactIds: [artifactId] });
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(process.env.MKETY_STUDIO_LARGE_TRANSFERS_ENABLED === 'true' ? 110_000 : 24_000)]);
      const result = await deliverStudioMedia({ scope, artifactId, signal, authorize,
        content: createStudioPrivateMedia(database).content });
      const { contentType } = result;
      const extension = contentType === 'image/png' ? 'png' : contentType === 'audio/wav' ? 'wav' : contentType === 'video/mp4' ? 'mp4' : 'mp3';
      return new Response(result.stream ?? result.bytes, { headers: { ...headers, 'Content-Type': contentType,
        'Content-Length': String(result.byteLength ?? result.bytes?.byteLength), 'Content-Disposition': 'attachment; filename="studio-media.' + extension + '"' } });
    });
  } catch { return unavailable(); }
}

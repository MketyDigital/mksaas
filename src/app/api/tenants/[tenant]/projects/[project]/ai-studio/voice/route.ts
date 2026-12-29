import { z } from 'zod';

import { createWorkspaceSpeechRegistry } from '@/features/ai-runtime/server/workspace-speech-registry';
import { runWorkspaceVoice } from '@/features/ai-runtime/server/workspace-voice';
import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { requireProjectAccess } from '@/features/projects/server/access';
import { withRequestDatabase } from '@/shared/db/request';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { env } from '@/shared/lib/env';

export const maxDuration = 30;
type Context = { params: Promise<{ tenant: string; project: string }> };
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const unavailable = () => Response.json({ error: 'Workspace Voice unavailable. Check access, supported format, or MKredit.' }, { status: 422, headers });
function enabled() { return env.ENABLE_AI_FEATURES && process.env.MKETY_WORKSPACE_VOICE_ENABLED === 'true'; }
async function accessFor(context: Context) {
  const { tenant: tenantSlug, project: projectSlug } = await context.params;
  const access = await requireProjectAccess({ tenantSlug, projectSlug });
  if (access.status !== 'ok' || !await hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.ai' })) return null;
  return { tenantId: access.tenant.id, projectId: access.project.id, userId: access.session.user.id };
}
export async function GET(_request: Request, context: Context) {
  if (!enabled()) return new Response(null, { status: 404, headers });
  return withRequestDatabase(async (database) => {
    if (!await accessFor(context)) return unavailable();
    return Response.json(await createWorkspaceSpeechRegistry(database).options(), { headers });
  });
}
export async function POST(request: Request, context: Context) {
  if (!enabled()) return new Response(null, { status: 404, headers });
  if (request.headers.get('sec-fetch-site') === 'cross-site' || (request.headers.get('origin') && request.headers.get('origin') !== new URL(request.url).origin)) return unavailable();
  const operationKey = z.uuid().safeParse(request.headers.get('x-workspace-voice-operation'));
  const kind = request.headers.get('x-workspace-voice-kind');
  const type = request.headers.get('content-type')?.split(';')[0];
  const body = request.body;
  if (!operationKey.success || !body || !((kind === 'read-aloud' && type === 'text/plain') || (kind === 'dictation' && type === 'audio/wav'))) return unavailable();
  try {
    return await withRequestDatabase(async (database) => {
      const scope = await accessFor(context);
      if (!scope) return unavailable();
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(24_000)]);
      const authorize = async () => {
        const current = await accessFor(context);
        if (!enabled() || !current || current.tenantId !== scope.tenantId || current.projectId !== scope.projectId ||
          current.userId !== scope.userId) throw new Error('Workspace Voice authorization unavailable.');
      };
      const bytes = await readPrivateObject(body, undefined, kind === 'read-aloud' ? 2000 : 12_000_000, signal);
      const work = kind === 'read-aloud' ? { kind: 'read-aloud' as const, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
        : { kind: 'dictation' as const, bytes };
      const result = await runWorkspaceVoice({ database, ...scope, operationKey: operationKey.data, work, signal, authorize });
      return result.kind === 'read-aloud' ? new Response(result.audio, { headers: { ...headers, 'Content-Type': 'audio/wav' } })
        : Response.json({ text: result.text }, { headers });
    });
  } catch { return unavailable(); }
}

import { z } from 'zod';

import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { requireProjectAccess } from '@/features/projects/server/access';
import { createWorkspaceBuilderStore } from '@/features/projects/server/workspace-builder-store';
import { exportBuilderZip } from '@/features/projects/workspaces/ai/builder-export';
import { withRequestDatabase } from '@/shared/db/request';
import { env } from '@/shared/lib/env';

type Context = { params: Promise<{ tenant: string; project: string }> };
const uuid = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const path = z.string().max(180);
const source = z.string().max(256000);
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), files: z.array(z.strictObject({ path, content: source })).min(1).max(40) }),
  z.strictObject({ action: z.literal('patch'), expectedId: uuid, expectedDigest: digest,
    changes: z.array(z.strictObject({ path, before: source.nullable(), after: source.nullable() })).min(1).max(40) }),
]);
function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } });
}
function enabled() {
  return env.ENABLE_AI_FEATURES && process.env.MKETY_WORKSPACE_BUILDER_ENABLED === 'true';
}
async function scopeFor(context: Context) {
  const { tenant: tenantSlug, project: projectSlug } = await context.params;
  const access = await requireProjectAccess({ tenantSlug, projectSlug });
  if (access.status !== 'ok' || !await hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.ai' })) return null;
  return { tenantId: access.tenant.id, projectId: access.project.id, userId: access.session.user.id };
}
async function boundedBody(request: Request): Promise<unknown> {
  if (!request.body || request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '', bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 12_100_000) return null;
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch { return null; }
  finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
export async function GET(request: Request, context: Context) {
  if (!enabled()) return json({ error: 'Builder unavailable.' }, 404);
  return withRequestDatabase(async (database) => {
    const scope = await scopeFor(context);
    if (!scope) return json({ error: 'Builder unavailable.' }, 404);
    const query = new URL(request.url).searchParams;
    const id = query.get('id'), download = query.get('download');
    if ((id !== null && !uuid.safeParse(id).success) || (download !== null && (download !== 'zip' || !id))) return json({ error: 'Invalid revision request.' }, 400);
    const store = createWorkspaceBuilderStore(database, scope);
    const revision = id ? await store.read(id) : await store.head();
    if (id && !revision) return json({ error: 'Revision unavailable.' }, 404);
    if (download === 'zip' && revision) {
      const zip = await exportBuilderZip(revision.manifest, revision.sha256);
      return new Response(zip, { headers: { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="builder-source.zip"', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
    }
    return json({ revision, history: await store.list() });
  });
}
export async function POST(request: Request, context: Context) {
  if (!enabled()) return json({ error: 'Builder unavailable.' }, 404);
  if (request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Request unavailable.' }, 403);
  return withRequestDatabase(async (database) => {
    const scope = await scopeFor(context);
    if (!scope) return json({ error: 'Builder unavailable.' }, 404);
    const parsed = command.safeParse(await boundedBody(request));
    if (!parsed.success) return json({ error: 'Invalid builder request.' }, 400);
    const input = parsed.data;
    const store = createWorkspaceBuilderStore(database, scope);
    try {
      const revision = input.action === 'create' ? await store.create(input.files) : await store.patch(input.expectedId, input.expectedDigest, input.changes);
      return json({ revision, history: await store.list() }, 201);
    } catch {
      return json({ error: 'Revision could not be saved. Check file limits or reload the latest revision.' }, 409);
    }
  });
}

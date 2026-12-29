import { createHash } from 'node:crypto';
import { z } from 'zod';

import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { requireProjectAccess } from '@/features/projects/server/access';
import { createWorkspaceBuilderStore } from '@/features/projects/server/workspace-builder-store';
import { createWorkspaceOriginalStorage } from '@/features/projects/server/workspace-original-storage';
import { exportBuilderZip } from '@/features/projects/workspaces/ai/builder-export';
import {
  cancelWorkspaceSandboxTask,
  enqueueWorkspaceSandboxTask,
  readWorkspaceSandboxTaskResult,
  type WorkspaceSandboxTaskPlan,
} from '@/features/projects/workspaces/ai/workspace-sandbox-task-plan-store';
import { workspaceSandboxPreviewConfig } from '@/features/projects/workspaces/ai/workspace-sandbox-preview-config';
import { createWorkspaceSandboxPreviewStore } from '@/features/projects/workspaces/ai/workspace-sandbox-preview-store';
import { WORKSPACE_PREVIEW_EXCHANGE_PATH, workspacePreviewSessionHost } from '@/shared/sandbox/workspace-preview-origin';
import { withRequestDatabase } from '@/shared/db/request';
import { env } from '@/shared/lib/env';
import { DEFAULT_SANDBOX_LIMITS, MAX_WORKSPACE_BUILDER_ARCHIVE_BYTES } from '@/shared/sandbox/contracts';

export const maxDuration = 30;

type Context = { params: Promise<{ tenant: string; project: string }> };
const requestSchema = z.strictObject({ operationKey: z.uuid(), revisionId: z.uuid(), task: z.enum(['run', 'build', 'test', 'preview']) });
const cancelSchema = z.strictObject({ jobId: z.uuid() });
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers });
}

function enabled() {
  return env.ENABLE_AI_FEATURES &&
    process.env.MKETY_WORKSPACE_SANDBOX_TASK_API_ENABLED === 'true' &&
    process.env.MKETY_WORKSPACE_BUILDER_ENABLED === 'true' &&
    process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED === 'true' &&
    process.env.MKETY_WORKSPACE_ORIGINAL_FILES_ENABLED === 'true';
}

async function scopeFor(context: Context) {
  const { tenant: tenantSlug, project: projectSlug } = await context.params;
  const access = await requireProjectAccess({ tenantSlug, projectSlug });
  if (
    access.status !== 'ok' ||
    !(await hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.ai', now: new Date() }))
  ) return null;
  return { tenantId: access.tenant.id, projectId: access.project.id, userId: access.session.user.id };
}

async function boundedBody(request: Request): Promise<unknown> {
  if (!request.body || request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4096) return null;
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function GET(request: Request, context: Context) {
  if (!enabled()) return json({ error: 'Sandbox tasks unavailable.' }, 404);
  return withRequestDatabase(async (database) => {
    const scope = await scopeFor(context);
    if (!scope) return json({ error: 'Sandbox task unavailable.' }, 404);
    const jobId = new URL(request.url).searchParams.get('jobId');
    if (!z.uuid().safeParse(jobId).success) return json({ error: 'Invalid sandbox task request.' }, 400);
    const result = await readWorkspaceSandboxTaskResult(database, {
      jobId: jobId!, tenantId: scope.tenantId, projectId: scope.projectId, userId: scope.userId,
    });
    if (!result) return json({ error: 'Sandbox task unavailable.' }, 404);
    if (result.state === 'pending' && workspaceSandboxPreviewConfig()) {
      try {
        const lease = await createWorkspaceSandboxPreviewStore(database).findLease({
          ...scope, product: 'ai-workspace', sessionId: jobId!,
        });
        if (lease) return json({ state: 'preview-ready', expiresAt: lease.expiresAt }, 202);
      } catch {
        return json({ error: 'Sandbox status could not be confirmed.' }, 503);
      }
    }
    return json(result, result.state === 'pending' || result.state === 'reconcile' || result.state === 'cancelling' ? 202 : 200);
  });
}

export async function POST(request: Request, context: Context) {
  if (!enabled()) return json({ error: 'Sandbox tasks unavailable.' }, 404);
  if (request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Request unavailable.' }, 403);
  return withRequestDatabase(async (database) => {
    const scope = await scopeFor(context);
    if (!scope) return json({ error: 'Sandbox task unavailable.' }, 404);
    const parsed = requestSchema.safeParse(await boundedBody(request));
    if (!parsed.success) return json({ error: 'Invalid sandbox task request.' }, 400);
    if (parsed.data.task === 'preview' && !workspaceSandboxPreviewConfig()) return json({ error: 'Preview unavailable.' }, 404);

    try {
      const revision = await createWorkspaceBuilderStore(database, scope).read(parsed.data.revisionId);
      if (!revision) return json({ error: 'Builder revision unavailable.' }, 404);
      const zip = await exportBuilderZip(revision.manifest, revision.sha256);
      if (zip.byteLength > MAX_WORKSPACE_BUILDER_ARCHIVE_BYTES) return json({ error: 'Builder source exceeds the sandbox limit.' }, 413);
      const archiveSha256 = createHash('sha256').update(zip).digest('hex');
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(24_000)]);
      const owner = { ...scope };
      const artifactScope = { product: 'ai-workspace' as const, tenantId: scope.tenantId, projectId: scope.projectId };
      const storage = createWorkspaceOriginalStorage(database);
      const authorizeScope = async () => {
        signal.throwIfAborted();
        if (!enabled()) throw new Error('Sandbox task unavailable.');
        const current = await scopeFor(context);
        if (!current || JSON.stringify(current) !== JSON.stringify(owner)) throw new Error('Sandbox task unavailable.');
      };
      await authorizeScope();
      await storage.prepare(signal);
      await authorizeScope();
      const key = createHash('sha256').update(JSON.stringify([scope.userId, revision.id, revision.sha256])).digest('hex');
      const artifactId = await storage.content.store(
        { ...artifactScope, idempotencyKey: 'workspace-builder-source:' + key },
        { bytes: zip, mimeType: 'application/zip' },
        signal,
      );
      await authorizeScope();
      const source = await storage.content.resolve(artifactScope, artifactId, signal);
      if (source.revision.product !== 'ai-workspace' || source.revision.tenantId !== scope.tenantId ||
          source.revision.projectId !== scope.projectId || source.contentType !== 'application/zip' ||
          source.byteLength !== zip.byteLength || source.sha256 !== archiveSha256) {
        throw new Error('Stored builder source does not match its exported revision.');
      }
      const sourceForPlan: WorkspaceSandboxTaskPlan['source'] = {
        revision: {
          product: 'ai-workspace' as const,
          tenantId: source.revision.tenantId,
          projectId: source.revision.projectId,
          artifactId: source.revision.artifactId,
          revisionId: source.revision.revisionId,
        },
        storage: source.storage,
        sha256: source.sha256,
        byteLength: source.byteLength,
        contentType: 'application/zip',
      };
      const plan: WorkspaceSandboxTaskPlan = {
        scope: { product: 'ai-workspace', ...scope },
        operationKey: parsed.data.operationKey,
        source: sourceForPlan,
        task: parsed.data.task,
        limits: DEFAULT_SANDBOX_LIMITS,
      };
      const authorize = async (candidate: WorkspaceSandboxTaskPlan) => {
        if (
          candidate.scope.tenantId !== owner.tenantId ||
          candidate.scope.projectId !== owner.projectId ||
          candidate.scope.userId !== owner.userId ||
          candidate.source.revision.artifactId !== sourceForPlan.revision.artifactId ||
          candidate.source.revision.revisionId !== sourceForPlan.revision.revisionId ||
          candidate.source.sha256 !== sourceForPlan.sha256
        ) throw new Error('Sandbox task plan changed.');
        await authorizeScope();
        const currentSource = await storage.content.resolve(artifactScope, sourceForPlan.revision.artifactId, signal);
        if (
          currentSource.revision.revisionId !== sourceForPlan.revision.revisionId ||
          currentSource.sha256 !== sourceForPlan.sha256
        ) throw new Error('Pinned builder source is unavailable.');
      };
      const task = await enqueueWorkspaceSandboxTask(database, plan, authorize);
      return json(task, 202);
    } catch {
      return json({ error: 'Sandbox task could not be queued.' }, 503);
    }
  });
}

/** Cancellation is an owner-scoped request, never a browser-side provider call. */
export async function DELETE(request: Request, context: Context) {
  if (!enabled()) return json({ error: 'Sandbox tasks unavailable.' }, 404);
  if (request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Request unavailable.' }, 403);
  return withRequestDatabase(async (database) => {
    const scope = await scopeFor(context);
    if (!scope) return json({ error: 'Sandbox task unavailable.' }, 404);
    const parsed = cancelSchema.safeParse(await boundedBody(request));
    if (!parsed.success) return json({ error: 'Invalid sandbox cancellation request.' }, 400);
    try {
      const result = await cancelWorkspaceSandboxTask(database, { ...scope, jobId: parsed.data.jobId });
      if (!result) return json({ error: 'Sandbox task unavailable.' }, 404);
      return json(result, result.state === 'cancelling' || result.state === 'reconcile' || result.state === 'pending' ? 202 : 200);
    } catch {
      return json({ error: 'Sandbox cancellation could not be confirmed.' }, 503);
    }
  });
}

/** Issue a short-lived code only from the authenticated platform origin. */
export async function PATCH(request: Request, context: Context) {
  const origins = workspaceSandboxPreviewConfig();
  if (!enabled() || !origins) return json({ error: 'Preview unavailable.' }, 404);
  if (request.headers.get('origin') !== origins.platformOrigin || new URL(request.url).origin !== origins.platformOrigin ||
      request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Request unavailable.' }, 403);
  return withRequestDatabase(async (database) => {
    const scope = await scopeFor(context);
    if (!scope) return json({ error: 'Preview unavailable.' }, 404);
    const parsed = cancelSchema.safeParse(await boundedBody(request));
    if (!parsed.success) return json({ error: 'Invalid preview request.' }, 400);
    try {
      const sessionId = parsed.data.jobId;
      const ticket = await createWorkspaceSandboxPreviewStore(database).issueTicket({
        ...scope, product: 'ai-workspace', sessionId,
      });
      if (!ticket) return json({ error: 'Preview unavailable.' }, 404);
      return json({ ...ticket, action: workspacePreviewSessionHost(origins, sessionId) + WORKSPACE_PREVIEW_EXCHANGE_PATH });
    } catch { return json({ error: 'Preview unavailable.' }, 503); }
  });
}

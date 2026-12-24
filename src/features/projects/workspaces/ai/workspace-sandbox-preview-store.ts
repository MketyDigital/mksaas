import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { sharedJobs, workspaceSandboxRecoveries, workspaceSandboxTaskPlans } from '@/shared/db/schema';
import { WORKSPACE_PRIVATE_PREVIEW_PORT, type SandboxScope } from '@/shared/sandbox/contracts';
import type { WorkspacePreviewLease } from '@/shared/sandbox/workspace-preview-gateway';

import { prepareWorkspaceSandboxTaskPlan } from './workspace-sandbox-task-plan-store';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const MAX_PREVIEW_MS = 120_000;
const ticketMs = 30_000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const previewSchema = z.strictObject({
  port: z.literal(WORKSPACE_PRIVATE_PREVIEW_PORT),
  expiresAt: z.number().int().positive(),
  ticketHash: digest.nullable(),
  ticketExpiresAt: z.number().int().nonnegative(),
  sessionHash: digest.nullable(),
});
const allocationSchema = z.strictObject({ state: z.literal('allocated'),
  nativeId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/) });
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Access = SandboxScope & { sessionId: string };

export function createWorkspaceSandboxPreviewStore(database: Database) {
  async function current(tx: Tx, sessionId: string) {
    if (!z.uuid().safeParse(sessionId).success) return null;
    const [row] = await tx.select({ job: sharedJobs, plan: workspaceSandboxTaskPlans,
      journal: workspaceSandboxRecoveries,
      dbNow: sql<string>`floor(extract(epoch from clock_timestamp()) * 1000)::text`,
    }).from(sharedJobs)
      .innerJoin(workspaceSandboxTaskPlans, eq(workspaceSandboxTaskPlans.jobId, sharedJobs.id))
      .innerJoin(workspaceSandboxRecoveries, eq(workspaceSandboxRecoveries.jobId, sharedJobs.id))
      .where(and(eq(sharedJobs.id, sessionId), eq(sharedJobs.product, 'ai-workspace'),
        eq(sharedJobs.operation, 'workspace-sandbox-task-v1'),
        sql`${sharedJobs.state}->>'status' = 'leased'`,
        gt(sharedJobs.leaseUntil, sql`clock_timestamp()`),
        isNull(workspaceSandboxTaskPlans.cancelRequestedAt),
        isNull(workspaceSandboxTaskPlans.result), isNull(workspaceSandboxRecoveries.revokedAt)))
      .for('update');
    if (!row || row.job.state.status !== 'leased' || row.job.state.token !== row.journal.leaseToken ||
        !row.journal.plan || !row.journal.activeUserId) return null;
    const plan = await prepareWorkspaceSandboxTaskPlan(row.plan.plan);
    const journalPlan = await prepareWorkspaceSandboxTaskPlan(row.journal.plan);
    if (plan.planSha256 !== row.plan.planSha256 ||
        journalPlan.planSha256 !== plan.planSha256 || row.journal.planSha256 !== plan.planSha256 ||
        plan.requestSha256 !== row.job.requestSha256 || plan.admission.idempotencyKey !== row.job.idempotencyKey ||
        plan.plan.scope.userId !== row.plan.userId || plan.plan.scope.userId !== row.journal.activeUserId ||
        plan.plan.scope.tenantId !== row.job.tenantId || plan.plan.scope.projectId !== row.job.projectId) {
      throw new Error('Preview plan integrity mismatch.');
    }
    if (plan.plan.task !== 'preview') return null;
    const allocated = allocationSchema.safeParse(row.journal.nativeAllocation);
    if (!allocated.success) return null;
    const now = Number(row.dbNow);
    if (!Number.isSafeInteger(now) || !row.job.leaseUntil || now >= row.job.leaseUntil.getTime()) return null;
    const preview = row.journal.preview === null ? null : previewSchema.parse(row.journal.preview);
    return { ...row, scope: plan.plan.scope, limits: plan.plan.limits, now, preview, nativeId: allocated.data.nativeId };
  }

  function same(a: SandboxScope, b: SandboxScope) {
    return a.product === b.product && a.tenantId === b.tenantId &&
      a.projectId === b.projectId && a.userId === b.userId;
  }

  function active(row: Awaited<ReturnType<typeof current>>) {
    if (!row?.preview || row.preview.expiresAt <= row.now) return null;
    return { ...row, preview: row.preview };
  }

  function lease(row: NonNullable<ReturnType<typeof active>>): WorkspacePreviewLease {
    return { sessionId: row.job.id, scope: row.scope, provider: row.journal.provider,
      providerVersion: row.journal.providerVersion, port: row.preview.port,
      expiresAt: row.preview.expiresAt, state: 'active' };
  }

  async function write(tx: Tx, sessionId: string, preview: z.infer<typeof previewSchema>) {
    const [saved] = await tx.update(workspaceSandboxRecoveries).set({ preview })
      .where(and(eq(workspaceSandboxRecoveries.jobId, sessionId), isNull(workspaceSandboxRecoveries.revokedAt)))
      .returning({ id: workspaceSandboxRecoveries.jobId });
    if (!saved) throw new Error('Preview lease write failed.');
  }

  return {
    /** Worker-only publication after the private ingress receipt. */
    async publish(input: Access & { leaseToken: string; provider: string; providerVersion: string; port: number; expiresAt: number }) {
      return database.transaction(async (tx) => {
        const row = await current(tx, input.sessionId);
        if (!row || row.preview || !same(row.scope, input) ||
            row.journal.leaseToken !== input.leaseToken || row.journal.provider !== input.provider ||
            row.journal.providerVersion !== input.providerVersion || input.port !== WORKSPACE_PRIVATE_PREVIEW_PORT ||
            !Number.isSafeInteger(input.expiresAt)) throw new Error('Preview publication unavailable.');
        // Reserve cleanup time before the shared job lease expires.
        const expiresAt = Math.min(input.expiresAt, row.now + MAX_PREVIEW_MS,
          row.now + row.limits.idleSeconds * 1000 - 5_000, row.job.leaseUntil!.getTime() - 30_000);
        if (expiresAt <= row.now) throw new Error('Preview lifetime unavailable.');
        await write(tx, input.sessionId, { port: WORKSPACE_PRIVATE_PREVIEW_PORT, expiresAt,
          ticketHash: null, ticketExpiresAt: 0, sessionHash: null });
        return expiresAt;
      });
    },

    async findLease(input: Access) {
      return database.transaction(async (tx) => {
        const row = active(await current(tx, input.sessionId));
        return row && same(row.scope, input) ? lease(row) : null;
      });
    },

    /** Called after fresh platform authentication. Only a digest is stored. */
    async issueTicket(input: Access) {
      return database.transaction(async (tx) => {
        const row = active(await current(tx, input.sessionId));
        if (!row || !same(row.scope, input)) return null;
        const code = token();
        await write(tx, input.sessionId, { ...row.preview, ticketHash: hash(code),
          ticketExpiresAt: Math.min(row.now + ticketMs, row.preview.expiresAt) });
        return { code, expiresAt: Math.min(row.now + ticketMs, row.preview.expiresAt) };
      });
    },

    /** Atomic single-use exchange, scoped by the exact preview hostname. */
    async exchange(sessionId: string, code: string) {
      if (!tokenPattern.test(code)) return null;
      return database.transaction(async (tx) => {
        const row = active(await current(tx, sessionId));
        if (!row || row.preview.ticketHash !== hash(code) || row.preview.ticketExpiresAt <= row.now) return null;
        const credential = token();
        await write(tx, sessionId, { ...row.preview, ticketHash: null, ticketExpiresAt: 0,
          sessionHash: hash(credential) });
        return { credential, scope: row.scope, expiresAt: row.preview.expiresAt };
      });
    },

    async authenticate(sessionId: string, credential: string) {
      if (!tokenPattern.test(credential)) return null;
      return database.transaction(async (tx) => {
        const row = active(await current(tx, sessionId));
        return row && row.preview.sessionHash === hash(credential) ? row.scope : null;
      });
    },

    /** Private server lookup; native IDs are not part of public status or tickets. */
    async resolveIngress(input: WorkspacePreviewLease) {
      return database.transaction(async (tx) => {
        const row = active(await current(tx, input.sessionId));
        if (!row || !same(row.scope, input.scope) || row.journal.provider !== input.provider ||
            row.journal.providerVersion !== input.providerVersion || row.preview.port !== input.port ||
            row.preview.expiresAt !== input.expiresAt) return null;
        return { nativeId: row.nativeId, port: row.preview.port };
      });
    },
  };
}

import { createHash } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { sharedJobs, workspaceSandboxRecoveries, workspaceSandboxTaskPlans } from '@/shared/db/schema';
import { type JobInputs, jobInputsDigest } from '@/shared/infrastructure/job-inputs';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';
import { assertSandboxRequest, MAX_WORKSPACE_BUILDER_ARCHIVE_BYTES } from '@/shared/sandbox/contracts';

const uuid = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const artifactSchema = z.strictObject({
  revision: z.strictObject({
    product: z.literal('ai-workspace'), tenantId: uuid, projectId: uuid, artifactId: uuid, revisionId: uuid,
  }),
  storage: z.enum(['azure-blob', 'cloudflare-r2']),
  sha256: digest,
  byteLength: z.number().int().positive().max(MAX_WORKSPACE_BUILDER_ARCHIVE_BYTES),
  contentType: z.literal('application/zip'),
});
const limitsSchema = z.strictObject({
  cpuMillicores: z.number().int().positive().max(2000),
  memoryMiB: z.number().int().positive().max(4096),
  idleSeconds: z.number().int().positive().max(1800),
  sessionSeconds: z.number().int().positive().max(1800),
  maxOutputBytes: z.number().int().positive().max(65_536),
  maxSourceBytes: z.number().int().positive().max(50_000_000),
  maxExtractedBytes: z.number().int().positive().max(200_000_000),
}).refine((limits) => limits.idleSeconds <= limits.sessionSeconds);
const planSchema = z.strictObject({
  scope: z.strictObject({
    product: z.literal('ai-workspace'), tenantId: uuid, projectId: uuid, userId: z.string().min(1).max(128),
  }),
  operationKey: uuid,
  source: artifactSchema,
  task: z.enum(['run', 'build', 'test', 'preview']),
  limits: limitsSchema,
});
export const workspaceSandboxTaskResultSchema = z.strictObject({
  status: z.enum(['succeeded', 'failed', 'timed-out', 'cancelled']),
  output: z.string().max(65_536),
  outputTruncated: z.boolean(),
  runtimeMs: z.number().int().min(0).max(1_800_000),
});
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export type WorkspaceSandboxTaskPlan = z.infer<typeof planSchema>;

export async function prepareWorkspaceSandboxTaskPlan(raw: unknown) {
  const plan = planSchema.parse(raw);
  if (plan.scope.tenantId !== plan.source.revision.tenantId ||
      plan.scope.projectId !== plan.source.revision.projectId) {
    throw new Error('Workspace sandbox plan scope mismatch.');
  }
  assertSandboxRequest({ sandboxId: plan.operationKey, scope: plan.scope, source: plan.source, limits: plan.limits });
  const inputs: JobInputs = {
    version: 1,
    artifacts: [{
      role: 'source',
      artifactId: plan.source.revision.artifactId,
      revisionId: plan.source.revision.revisionId,
      sha256: plan.source.sha256,
    }],
  };
  const requestSha256 = await jobInputsDigest(inputs);
  const planSha256 = hash(plan);
  const admission = {
    scope: { product: 'ai-workspace' as const, tenantId: plan.scope.tenantId, projectId: plan.scope.projectId },
    operation: 'workspace-sandbox-task-v1',
    idempotencyKey: 'sandbox-' + hash([plan.scope.userId, plan.operationKey]),
    requestSha256,
  };
  return { plan, planSha256, requestSha256, inputs, admission };
}

/** Call only after server-side project membership and execution entitlement checks. */
export async function enqueueWorkspaceSandboxTask(
  database: Database,
  raw: unknown,
  authorize: (plan: WorkspaceSandboxTaskPlan) => Promise<void>,
) {
  const prepared = await prepareWorkspaceSandboxTaskPlan(raw);
  await authorize(prepared.plan);
  return database.transaction(async (tx) => {
    // Never perform outer-connection authorization from inside this transaction.
    // The worker independently reauthorizes immediately before provider dispatch.
    const jobs = createPostgresJobDelivery(tx, { maxAttempts: 3, leaseMs: 600_000, retryDelayMs: 30_000 });
    const job = await jobs.submit({ ...prepared.admission, inputs: prepared.inputs });
    await tx.insert(workspaceSandboxTaskPlans).values({
      jobId: job.id, userId: prepared.plan.scope.userId,
      planSha256: prepared.planSha256, plan: prepared.plan,
    }).onConflictDoNothing();
    const [stored] = await tx.select().from(workspaceSandboxTaskPlans)
      .where(eq(workspaceSandboxTaskPlans.jobId, job.id));
    if (!stored || stored.userId !== prepared.plan.scope.userId ||
        stored.planSha256 !== prepared.planSha256 ||
        JSON.stringify(planSchema.parse(stored.plan)) !== JSON.stringify(prepared.plan)) {
      throw new Error('Workspace sandbox task plan conflict.');
    }
    return { jobId: job.id, status: job.state.status };
  });
}

export async function loadWorkspaceSandboxTaskPlan(
  database: Pick<Database, 'select'>, jobId: string, tenantId: string, projectId: string,
) {
  const [row] = await database.select({ stored: workspaceSandboxTaskPlans, job: sharedJobs })
    .from(workspaceSandboxTaskPlans)
    .innerJoin(sharedJobs, eq(sharedJobs.id, workspaceSandboxTaskPlans.jobId))
    .where(and(
      eq(sharedJobs.id, jobId), eq(sharedJobs.tenantId, tenantId), eq(sharedJobs.projectId, projectId),
      eq(sharedJobs.product, 'ai-workspace'), eq(sharedJobs.operation, 'workspace-sandbox-task-v1'),
    ));
  if (!row) return null;
  const prepared = await prepareWorkspaceSandboxTaskPlan(row.stored.plan);
  if (prepared.plan.scope.tenantId !== tenantId || prepared.plan.scope.projectId !== projectId ||
      row.stored.userId !== prepared.plan.scope.userId ||
      row.stored.planSha256 !== prepared.planSha256 ||
      row.job.requestSha256 !== prepared.requestSha256 ||
      row.job.idempotencyKey !== prepared.admission.idempotencyKey) {
    throw new Error('Workspace sandbox task plan integrity mismatch.');
  }
  return { ...prepared, jobState: row.job.state };
}

export async function persistWorkspaceSandboxTaskResult(
  database: Pick<Database, 'transaction'>,
  input: { jobId: string; leaseToken: string; requestSha256: string; planSha256: string; result: unknown },
) {
  const result = workspaceSandboxTaskResultSchema.parse(input.result);
  if (new TextEncoder().encode(result.output).byteLength > 65_536) throw new Error('Sandbox result exceeds the output limit.');
  return database.transaction(async (tx) => {
    const [row] = await tx.select({ stored: workspaceSandboxTaskPlans, job: sharedJobs, journal: workspaceSandboxRecoveries })
      .from(workspaceSandboxTaskPlans)
      .innerJoin(sharedJobs, eq(sharedJobs.id, workspaceSandboxTaskPlans.jobId))
      .innerJoin(workspaceSandboxRecoveries, eq(workspaceSandboxRecoveries.jobId, sharedJobs.id))
      .where(and(
        eq(sharedJobs.id, input.jobId), eq(sharedJobs.product, 'ai-workspace'),
        eq(sharedJobs.operation, 'workspace-sandbox-task-v1'),
        eq(sharedJobs.requestSha256, input.requestSha256),
        sql`${sharedJobs.state}->>'status' = 'leased'`,
        sql`${sharedJobs.state}->>'token' = ${input.leaseToken}`,
        gt(sharedJobs.leaseUntil, sql`clock_timestamp()`),
        eq(workspaceSandboxTaskPlans.planSha256, input.planSha256),
        isNull(workspaceSandboxTaskPlans.cancelRequestedAt),
        eq(workspaceSandboxRecoveries.leaseToken, input.leaseToken),
        eq(workspaceSandboxRecoveries.planSha256, input.planSha256),
        isNull(workspaceSandboxRecoveries.revokedAt),
      )).for('update');
    if (!row) throw new Error('Workspace sandbox task result scope mismatch.');
    const prepared = await prepareWorkspaceSandboxTaskPlan(row.stored.plan);
    if (prepared.planSha256 !== input.planSha256 || prepared.requestSha256 !== input.requestSha256 ||
        prepared.plan.scope.userId !== row.stored.userId || prepared.plan.scope.userId !== row.journal.activeUserId ||
        prepared.plan.scope.tenantId !== row.job.tenantId || prepared.plan.scope.projectId !== row.job.projectId ||
        prepared.admission.idempotencyKey !== row.job.idempotencyKey) {
      throw new Error('Workspace sandbox task result plan mismatch.');
    }
    if (row.stored.result) {
      if (JSON.stringify(workspaceSandboxTaskResultSchema.parse(row.stored.result)) !== JSON.stringify(result)) {
        throw new Error('Workspace sandbox task result conflict.');
      }
      return;
    }
    const [updated] = await tx.update(workspaceSandboxTaskPlans)
      .set({ result, completedAt: sql`clock_timestamp()` })
      .where(and(eq(workspaceSandboxTaskPlans.jobId, input.jobId), isNull(workspaceSandboxTaskPlans.result)))
      .returning({ jobId: workspaceSandboxTaskPlans.jobId });
    if (!updated) throw new Error('Workspace sandbox task result write conflict.');
  });
}

export async function readWorkspaceSandboxTaskResult(
  database: Pick<Database, 'select'>,
  input: { jobId: string; tenantId: string; projectId: string; userId: string },
) {
  const [row] = await database.select({ stored: workspaceSandboxTaskPlans, job: sharedJobs, journal: workspaceSandboxRecoveries })
    .from(workspaceSandboxTaskPlans)
    .innerJoin(sharedJobs, eq(sharedJobs.id, workspaceSandboxTaskPlans.jobId))
    .leftJoin(workspaceSandboxRecoveries, eq(workspaceSandboxRecoveries.jobId, sharedJobs.id))
    .where(and(
      eq(sharedJobs.id, input.jobId), eq(sharedJobs.tenantId, input.tenantId),
      eq(sharedJobs.projectId, input.projectId), eq(sharedJobs.product, 'ai-workspace'),
      eq(sharedJobs.operation, 'workspace-sandbox-task-v1'),
      eq(workspaceSandboxTaskPlans.userId, input.userId),
    ));
  if (!row) return null;
  const prepared = await prepareWorkspaceSandboxTaskPlan(row.stored.plan);
  if (prepared.plan.scope.tenantId !== input.tenantId || prepared.plan.scope.projectId !== input.projectId ||
      prepared.plan.scope.userId !== input.userId || row.stored.userId !== prepared.plan.scope.userId ||
      row.stored.planSha256 !== prepared.planSha256 ||
      row.job.requestSha256 !== prepared.requestSha256 ||
      row.job.idempotencyKey !== prepared.admission.idempotencyKey) {
    throw new Error('Workspace sandbox task result integrity mismatch.');
  }
  const state = row.job.state.status;
  if (row.stored.cancelRequestedAt) {
    if (row.stored.result || state === 'completed') throw new Error('Sandbox cancellation conflicts with its result.');
    if (state === 'failed' && (!row.journal || row.journal.revokedAt)) return { state: 'cancelled' as const };
    return { state: 'cancelling' as const };
  }
  if (state === 'reconcile' || ((state === 'completed' || state === 'failed') && row.journal && !row.journal.revokedAt)) {
    return { state: 'reconcile' as const };
  }
  if (state !== 'completed' && state !== 'failed') return { state: 'pending' as const };
  if (!row.stored.result && !row.stored.completedAt && state === 'failed') {
    // Retry exhaustion can fail a job without ever dispatching customer code.
    return { state, result: null, completedAt: null };
  }
  if (!row.stored.result || !row.stored.completedAt) {
    throw new Error('Settled workspace sandbox task result is unavailable.');
  }
  const result = workspaceSandboxTaskResultSchema.parse(row.stored.result);
  if ((state === 'completed') !== (result.status === 'succeeded')) {
    throw new Error('Workspace sandbox task result disagrees with its job state.');
  }
  return { state, result, completedAt: row.stored.completedAt };
}

type CancellationStatus = { state: 'cancelled' | 'cancelling' | 'pending' | 'reconcile' | 'completed' | 'failed' };

/** Lock the same job/plan as dispatch and receipt persistence. A recorded
 * dispatch is never treated as stopped merely because the user cancelled.
 */
export async function cancelWorkspaceSandboxTask(
  database: Pick<Database, 'transaction'>,
  input: { jobId: string; tenantId: string; projectId: string; userId: string },
): Promise<CancellationStatus | null> {
  return database.transaction(async (tx) => {
    const [row] = await tx.select({ stored: workspaceSandboxTaskPlans, job: sharedJobs })
      .from(workspaceSandboxTaskPlans)
      .innerJoin(sharedJobs, eq(sharedJobs.id, workspaceSandboxTaskPlans.jobId))
      .where(and(eq(sharedJobs.id, input.jobId), eq(sharedJobs.tenantId, input.tenantId),
        eq(sharedJobs.projectId, input.projectId), eq(sharedJobs.product, 'ai-workspace'),
        eq(sharedJobs.operation, 'workspace-sandbox-task-v1'), eq(workspaceSandboxTaskPlans.userId, input.userId)))
      .for('update');
    if (!row) return null;
    const { stored, job } = row;
    const prepared = await prepareWorkspaceSandboxTaskPlan(stored.plan);
    if (prepared.plan.scope.userId !== input.userId || prepared.plan.scope.tenantId !== input.tenantId ||
        prepared.plan.scope.projectId !== input.projectId || prepared.planSha256 !== stored.planSha256 ||
        prepared.requestSha256 !== job.requestSha256 || prepared.admission.idempotencyKey !== job.idempotencyKey) {
      throw new Error('Sandbox cancellation plan mismatch.');
    }
    const state = job.state;
    const [journal] = await tx.select().from(workspaceSandboxRecoveries)
      .where(eq(workspaceSandboxRecoveries.jobId, job.id));
    if (stored.cancelRequestedAt) return { state: state.status === 'failed' && (!journal || journal.revokedAt) ? 'cancelled' : 'cancelling' };
    if (state.status === 'completed' || state.status === 'failed') {
      return { state: journal && !journal.revokedAt ? 'reconcile' : state.status };
    }
    // A result already written under the lease wins over a later cancellation.
    if (stored.result || stored.completedAt) return { state: state.status === 'reconcile' ? 'reconcile' : 'pending' };
    // A legacy/ambiguous reconciliation without a journal has no stop proof.
    if (!journal && state.status === 'reconcile') return { state: 'reconcile' };
    if (journal && ((state.status !== 'leased' && state.status !== 'reconcile') ||
      journal.leaseToken !== state.token || journal.planSha256 !== stored.planSha256)) {
      throw new Error('Sandbox cancellation recovery identity mismatch.');
    }
    await tx.update(workspaceSandboxTaskPlans).set({ cancelRequestedAt: sql`clock_timestamp()` })
      .where(eq(workspaceSandboxTaskPlans.jobId, job.id));
    if (!journal || journal.revokedAt) {
      await tx.update(sharedJobs).set({
        state: { status: 'failed', attempts: state.attempts }, leaseUntil: null, deliveryAt: null,
      }).where(eq(sharedJobs.id, job.id));
      return { state: 'cancelled' };
    }
    // The recovery timer can now revoke the provider ID, including in-flight
    // creation. No new lease or result receipt can be admitted.
    await tx.update(sharedJobs).set({
      state: { status: 'reconcile', attempts: state.attempts, token: journal.leaseToken },
      leaseUntil: null, deliveryAt: null,
    }).where(eq(sharedJobs.id, job.id));
    return { state: 'cancelling' };
  });
}

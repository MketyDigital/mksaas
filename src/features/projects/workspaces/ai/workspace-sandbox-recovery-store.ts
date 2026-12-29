import { and, eq, gt, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';

import type { Database } from '@/shared/db';
import { sharedJobs, workspaceSandboxRecoveries, workspaceSandboxTaskPlans } from '@/shared/db/schema';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';
import { assertSandboxRequest } from '@/shared/sandbox/contracts';
import { recoverWorkspaceSandbox, type WorkspaceSandboxRecoveryProvider } from '@/shared/sandbox/workspace-recovery';

import {
  loadWorkspaceSandboxTaskPlan,
  prepareWorkspaceSandboxTaskPlan,
  workspaceSandboxTaskResultSchema,
} from './workspace-sandbox-task-plan-store';

type ProviderIdentity = Pick<WorkspaceSandboxRecoveryProvider, 'provider' | 'version'>;
type Dispatch = { jobId: string; tenantId: string; projectId: string; leaseToken: string };
type RecoveryRow = typeof workspaceSandboxRecoveries.$inferSelect;
type JobRow = typeof sharedJobs.$inferSelect;

function assertProvider(identity: ProviderIdentity) {
  if (![identity.provider, identity.version].every((value) =>
    typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value))) {
    throw new Error('Invalid sandbox recovery provider identity.');
  }
}

export class WorkspaceSandboxUserBusyError extends Error {
  constructor() { super('A workspace sandbox is already active for this user.'); }
}

/** Must commit before any provider create. A journal is single-use per stable job ID. */
export async function recordWorkspaceSandboxDispatch(
  database: Pick<Database, 'transaction'>, input: Dispatch, identity: ProviderIdentity,
) {
  assertProvider(identity);
  await database.transaction(async (tx) => {
    const [locked] = await tx.select({ id: sharedJobs.id }).from(sharedJobs)
      .innerJoin(workspaceSandboxTaskPlans, eq(workspaceSandboxTaskPlans.jobId, sharedJobs.id))
      .where(and(eq(sharedJobs.id, input.jobId), eq(sharedJobs.tenantId, input.tenantId),
        eq(sharedJobs.projectId, input.projectId), eq(sharedJobs.product, 'ai-workspace'),
        eq(sharedJobs.operation, 'workspace-sandbox-task-v1'),
        sql`${sharedJobs.state}->>'status' = 'leased'`,
        sql`${sharedJobs.state}->>'token' = ${input.leaseToken}`,
        gt(sharedJobs.leaseUntil, sql`clock_timestamp()`))).for('update');
    if (!locked) throw new Error('Sandbox dispatch lease is unavailable.');
    const prepared = await loadWorkspaceSandboxTaskPlan(tx, input.jobId, input.tenantId, input.projectId);
    if (!prepared) throw new Error('Sandbox dispatch plan is unavailable.');
    assertSandboxRequest({ sandboxId: input.jobId, scope: prepared.plan.scope,
      source: prepared.plan.source, limits: prepared.plan.limits });
    const [recorded] = await tx.insert(workspaceSandboxRecoveries).values({
      jobId: input.jobId, leaseToken: input.leaseToken, provider: identity.provider,
      providerVersion: identity.version, planSha256: prepared.planSha256, plan: prepared.plan,
      activeUserId: prepared.plan.scope.userId,
    }).onConflictDoNothing().returning({ id: workspaceSandboxRecoveries.jobId });
    if (!recorded) {
      const [sameJob] = await tx.select({ id: workspaceSandboxRecoveries.jobId })
        .from(workspaceSandboxRecoveries).where(eq(workspaceSandboxRecoveries.jobId, input.jobId));
      if (sameJob) throw new Error('Sandbox dispatch already has a recovery record.');
      // This statement inserted nothing and no previous dispatch exists for this job.
      throw new WorkspaceSandboxUserBusyError();
    }
  });
}

async function revokeRecorded(
  database: Database, journal: RecoveryRow, job: JobRow,
  adapter: WorkspaceSandboxRecoveryProvider, signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (journal.jobId !== job.id || job.product !== 'ai-workspace' ||
      job.operation !== 'workspace-sandbox-task-v1' ||
      journal.provider !== adapter.provider || journal.providerVersion !== adapter.version ||
      ((job.state.status === 'leased' || job.state.status === 'reconcile') &&
        job.state.token !== journal.leaseToken)) {
    throw new Error('Sandbox recovery identity mismatch.');
  }
  if (journal.revokedAt) return;
  const pending = and(eq(workspaceSandboxRecoveries.jobId, job.id),
    eq(workspaceSandboxRecoveries.leaseToken, journal.leaseToken), isNull(workspaceSandboxRecoveries.revokedAt));
  const [attempted] = await database.update(workspaceSandboxRecoveries)
    .set({ attemptedAt: sql`clock_timestamp()` }).where(pending)
    .returning({ id: workspaceSandboxRecoveries.jobId });
  if (!attempted) return;
  // Rotate malformed records too, before attempting plan validation.
  const prepared = await prepareWorkspaceSandboxTaskPlan(journal.plan);
  if (prepared.planSha256 !== journal.planSha256 ||
      prepared.requestSha256 !== job.requestSha256 ||
      prepared.admission.idempotencyKey !== job.idempotencyKey ||
      prepared.plan.scope.tenantId !== job.tenantId || prepared.plan.scope.projectId !== job.projectId ||
      journal.activeUserId !== prepared.plan.scope.userId) {
    throw new Error('Sandbox recovery plan integrity mismatch.');
  }
  await recoverWorkspaceSandbox({ sandboxId: job.id, scope: prepared.plan.scope,
    source: prepared.plan.source, limits: prepared.plan.limits },
    { provider: journal.provider, version: journal.providerVersion }, adapter, signal);
  // The provider's idempotent revocation must cover in-flight creation.
  // Do not retain the copied user scope once that receipt is confirmed.
  const [confirmed] = await database.update(workspaceSandboxRecoveries)
    .set({ revokedAt: sql`clock_timestamp()`, plan: null, activeUserId: null, preview: null })
    .where(and(pending, or(isNull(workspaceSandboxRecoveries.nativeAllocation),
      sql`${workspaceSandboxRecoveries.nativeAllocation} IN ('{"state":"revoked"}'::jsonb, '{"state":"revoked","neverDispatched":true}'::jsonb)`)))
    .returning({ id: workspaceSandboxRecoveries.jobId });
  if (!confirmed) {
    const [current] = await database.select({ revokedAt: workspaceSandboxRecoveries.revokedAt })
      .from(workspaceSandboxRecoveries).where(eq(workspaceSandboxRecoveries.jobId, job.id));
    if (!current?.revokedAt) throw new Error('Native sandbox deletion fence remains unconfirmed.');
  }
}

/** Normal one-shot worker cleanup, including ambiguous create failures. */
export async function revokeWorkspaceSandboxDispatch(
  database: Database, input: Dispatch, adapter: WorkspaceSandboxRecoveryProvider, signal: AbortSignal,
) {
  const [row] = await database.select({ journal: workspaceSandboxRecoveries, job: sharedJobs })
    .from(workspaceSandboxRecoveries).innerJoin(sharedJobs, eq(sharedJobs.id, workspaceSandboxRecoveries.jobId))
    .where(and(eq(sharedJobs.id, input.jobId), eq(sharedJobs.tenantId, input.tenantId),
      eq(sharedJobs.projectId, input.projectId), eq(workspaceSandboxRecoveries.leaseToken, input.leaseToken)));
  if (!row) throw new Error('Sandbox recovery record is unavailable.');
  await revokeRecorded(database, row.journal, row.job, adapter, signal);
}

/** Scheduler entry point. No creation, rerun, or job outcome inferred from cleanup.
 * Revocation is idempotent, so overlapping sweeps are safe. An active lease is
 * never selected. Failed rows rotate to the back rather than starving others.
 */
export async function recoverWorkspaceSandboxDispatches(
  database: Database, adapter: WorkspaceSandboxRecoveryProvider, signal: AbortSignal, batchSize = 5,
) {
  assertProvider(adapter);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 20) throw new Error('Invalid sandbox recovery batch.');
  signal.throwIfAborted();
  const rows = await database.select({ journal: workspaceSandboxRecoveries, job: sharedJobs })
    .from(workspaceSandboxRecoveries).innerJoin(sharedJobs, eq(sharedJobs.id, workspaceSandboxRecoveries.jobId))
    .where(and(eq(sharedJobs.product, 'ai-workspace'), eq(sharedJobs.operation, 'workspace-sandbox-task-v1'),
      eq(workspaceSandboxRecoveries.provider, adapter.provider),
      eq(workspaceSandboxRecoveries.providerVersion, adapter.version),
      isNull(workspaceSandboxRecoveries.revokedAt),
      or(sql`${sharedJobs.state}->>'status' IN ('reconcile', 'completed', 'failed')`,
        and(sql`${sharedJobs.state}->>'status' = 'leased'`, lte(sharedJobs.leaseUntil, sql`clock_timestamp()`)))))
    .orderBy(sql`${workspaceSandboxRecoveries.attemptedAt} NULLS FIRST`, workspaceSandboxRecoveries.jobId)
    .limit(batchSize);
  let sandboxRevoked = 0;
  let sandboxHeld = 0;
  for (const row of rows) {
    if (signal.aborted) break;
    try {
      await revokeRecorded(database, row.journal, row.job, adapter, signal);
      sandboxRevoked++;
    } catch {
      sandboxHeld++;
    }
  }
  return { sandboxRevoked, sandboxHeld };
}

/** Finalize only an existing lease-written result, explicit cancellation, or
 * an atomic native pre-create seal after confirmed permanent revocation.
 * Other missing results are NOT failure receipts and remain held.
 * This step never contacts the provider or repeats execution.
 */
export async function finalizeRecoveredWorkspaceSandboxTasks(
  database: Database, signal: AbortSignal, batchSize = 5,
) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 20) throw new Error('Invalid sandbox finalization batch.');
  signal.throwIfAborted();
  const rows = await database.select({
    journal: workspaceSandboxRecoveries, job: sharedJobs, stored: workspaceSandboxTaskPlans,
  }).from(workspaceSandboxRecoveries)
    .innerJoin(sharedJobs, eq(sharedJobs.id, workspaceSandboxRecoveries.jobId))
    .innerJoin(workspaceSandboxTaskPlans, eq(workspaceSandboxTaskPlans.jobId, sharedJobs.id))
    .where(and(eq(sharedJobs.product, 'ai-workspace'), eq(sharedJobs.operation, 'workspace-sandbox-task-v1'),
      sql`${sharedJobs.state}->>'status' = 'reconcile'`,
      isNotNull(workspaceSandboxRecoveries.revokedAt), isNull(workspaceSandboxRecoveries.plan),
      isNull(workspaceSandboxRecoveries.activeUserId),
      or(and(isNotNull(workspaceSandboxTaskPlans.result), isNotNull(workspaceSandboxTaskPlans.completedAt)),
        and(or(isNotNull(workspaceSandboxTaskPlans.cancelRequestedAt),
          sql`${workspaceSandboxRecoveries.nativeAllocation} = '{"state":"revoked","neverDispatched":true}'::jsonb`), isNull(workspaceSandboxTaskPlans.result),
          isNull(workspaceSandboxTaskPlans.completedAt)))))
    .orderBy(sql`${workspaceSandboxRecoveries.attemptedAt} NULLS FIRST`, sharedJobs.id).limit(batchSize);
  const jobs = createPostgresJobDelivery(database, { maxAttempts: 3, leaseMs: 600_000, retryDelayMs: 30_000 });
  let sandboxFinalized = 0;
  for (const { journal, job, stored } of rows) {
    if (signal.aborted) break;
    try {
      // Rotate invalid receipts instead of indefinitely starving later rows.
      await database.update(workspaceSandboxRecoveries).set({ attemptedAt: sql`clock_timestamp()` })
        .where(and(eq(workspaceSandboxRecoveries.jobId, job.id), eq(workspaceSandboxRecoveries.leaseToken, journal.leaseToken)));
      if (job.state.status !== 'reconcile' || job.state.token !== journal.leaseToken ||
          !journal.revokedAt) continue;
      const prepared = await prepareWorkspaceSandboxTaskPlan(stored.plan);
      if (prepared.plan.scope.tenantId !== job.tenantId || prepared.plan.scope.projectId !== job.projectId ||
          stored.userId !== prepared.plan.scope.userId || prepared.planSha256 !== stored.planSha256 ||
          prepared.planSha256 !== journal.planSha256 || prepared.requestSha256 !== job.requestSha256 ||
          prepared.admission.idempotencyKey !== job.idempotencyKey) continue;
      let outcome: 'completed' | 'failed';
      if (stored.cancelRequestedAt) {
        if (stored.result || stored.completedAt) continue;
        outcome = 'failed'; // Owner-visible cancellation, not an execution failure receipt.
      } else if (journal.nativeAllocation?.state === 'revoked' && journal.nativeAllocation.neverDispatched === true) {
        if (stored.result || stored.completedAt) continue;
        outcome = 'failed'; // Proven no native request; no fabricated execution result.
      } else {
        if (!stored.completedAt || !stored.result || stored.completedAt.getTime() > journal.revokedAt.getTime()) continue;
        const result = workspaceSandboxTaskResultSchema.parse(stored.result);
        outcome = result.status === 'succeeded' ? 'completed' : 'failed';
      }
      signal.throwIfAborted();
      if (await jobs.finalizeReconciledJob(prepared.admission.scope, job.id, journal.leaseToken, outcome)) sandboxFinalized++;
    } catch {
      // Preserve reconciliation if the receipt cannot be verified.
    }
  }
  return { sandboxFinalized };
}

import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { sharedJobs, workspaceSandboxRecoveries } from '@/shared/db/schema';
import { assertSandboxRequest, type SandboxRequest } from '@/shared/sandbox/contracts';

import { prepareWorkspaceSandboxTaskPlan } from './workspace-sandbox-task-plan-store';

const nativeId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/);
const allocationSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('creating') }),
  z.strictObject({ state: z.literal('allocated'), nativeId }),
  z.strictObject({ state: z.literal('revoking'), nativeId }),
  z.strictObject({ state: z.literal('revoked'), neverDispatched: z.literal(true).optional() }),
]);

type Identity = { provider: string; version: string };
type Allocation = z.infer<typeof allocationSchema>;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Only trusted provider adapters use this mapping. A single application job
 * can start at most one native create. Native IDs are never customer input.
 * A lost create response remains ambiguous: a list-by-label miss is not proof.
 */
export function createWorkspaceSandboxNativeAllocationStore(database: Database, identity: Identity) {
  async function locked(tx: Tx, request: SandboxRequest, allowConfirmedRevocation = false) {
    assertSandboxRequest(request);
    const [row] = await tx.select({ journal: workspaceSandboxRecoveries, job: sharedJobs })
      .from(workspaceSandboxRecoveries)
      .innerJoin(sharedJobs, eq(sharedJobs.id, workspaceSandboxRecoveries.jobId))
      .where(and(eq(sharedJobs.id, request.sandboxId), eq(sharedJobs.product, 'ai-workspace'),
        eq(sharedJobs.operation, 'workspace-sandbox-task-v1'),
        eq(sharedJobs.tenantId, request.scope.tenantId), eq(sharedJobs.projectId, request.scope.projectId),
        eq(workspaceSandboxRecoveries.provider, identity.provider),
        eq(workspaceSandboxRecoveries.providerVersion, identity.version)))
      .for('update');
    if (!row) throw new Error('Native sandbox journal unavailable.');
    const allocation = row.journal.nativeAllocation === null ? null : allocationSchema.parse(row.journal.nativeAllocation);
    // A concurrent recovery sweep may already have scrubbed this exact job.
    // Only cleanup may acknowledge this immutable terminal receipt; do not
    // reconstruct the removed user plan or issue a second native deletion.
    if (allowConfirmedRevocation && row.journal.revokedAt && row.journal.plan === null &&
        row.journal.activeUserId === null && row.journal.preview === null && allocation?.state === 'revoked') {
      return { ...row, allocation };
    }
    if (!row.journal.plan || row.journal.revokedAt) throw new Error('Native sandbox journal unavailable.');
    const prepared = await prepareWorkspaceSandboxTaskPlan(row.journal.plan);
    const candidate = await prepareWorkspaceSandboxTaskPlan({
      ...prepared.plan, scope: request.scope, source: request.source, limits: request.limits,
    });
    if (prepared.planSha256 !== row.journal.planSha256 || candidate.planSha256 !== prepared.planSha256 ||
        prepared.requestSha256 !== row.job.requestSha256 || prepared.admission.idempotencyKey !== row.job.idempotencyKey ||
        row.journal.activeUserId !== request.scope.userId) throw new Error('Native sandbox journal mismatch.');
    return { ...row, allocation };
  }

  async function write(tx: Tx, request: SandboxRequest, allocation: Allocation) {
    const [updated] = await tx.update(workspaceSandboxRecoveries).set({ nativeAllocation: allocation })
      .where(and(eq(workspaceSandboxRecoveries.jobId, request.sandboxId), isNull(workspaceSandboxRecoveries.revokedAt)))
      .returning({ id: workspaceSandboxRecoveries.jobId });
    if (!updated) throw new Error('Native sandbox allocation write conflict.');
  }

  return {
    /** Commit before the provider request, with automatic create retries disabled. */
    async beginCreate(request: SandboxRequest) {
      await database.transaction(async (tx) => {
        const { journal, job, allocation } = await locked(tx, request);
        if (allocation || job.state.status !== 'leased' || job.state.token !== journal.leaseToken) {
          throw new Error('Native sandbox create unavailable.');
        }
        const [current] = await tx.select({ id: sharedJobs.id }).from(sharedJobs)
          .where(and(eq(sharedJobs.id, job.id), gt(sharedJobs.leaseUntil, sql`clock_timestamp()`)));
        if (!current) throw new Error('Native sandbox lease expired.');
        await write(tx, request, { state: 'creating' });
      });
    },

    /** Recheck the lease and allocation before sending customer data or commands. */
    async assertActive(request: SandboxRequest, id: string) {
      const parsed = nativeId.parse(id);
      await database.transaction(async (tx) => {
        const { journal, job, allocation } = await locked(tx, request);
        if (allocation?.state !== 'allocated' || allocation.nativeId !== parsed ||
            job.state.status !== 'leased' || job.state.token !== journal.leaseToken) {
          throw new Error('Native sandbox is not active.');
        }
        const [current] = await tx.select({ id: sharedJobs.id }).from(sharedJobs)
          .where(and(eq(sharedJobs.id, job.id), gt(sharedJobs.leaseUntil, sql`clock_timestamp()`)));
        if (!current) throw new Error('Native sandbox lease expired.');
      });
    },

    /** A definitive late create response is needed for recovery after cancellation. */
    async recordCreated(request: SandboxRequest, id: string) {
      const parsed = nativeId.parse(id);
      await database.transaction(async (tx) => {
        const { allocation } = await locked(tx, request);
        if (allocation?.state === 'allocated' && allocation.nativeId === parsed) return;
        if (allocation?.state !== 'creating') throw new Error('Native sandbox create receipt mismatch.');
        await write(tx, request, { state: 'allocated', nativeId: parsed });
      });
    },

    /** Seal an unstarted allocation against create; otherwise require its exact ID. */
    async beginRevoke(request: SandboxRequest): Promise<{ state: 'revoked' } | { state: 'revoking'; nativeId: string }> {
      return database.transaction(async (tx) => {
        const { allocation } = await locked(tx, request, true);
        if (allocation === null) {
          await write(tx, request, { state: 'revoked', neverDispatched: true });
          return { state: 'revoked' as const };
        }
        if (allocation.state === 'revoked') return { state: 'revoked' as const };
        if (allocation.state === 'creating') throw new Error('Native sandbox allocation remains ambiguous.');
        if (allocation.state === 'allocated') {
          const revoking = { state: 'revoking' as const, nativeId: allocation.nativeId };
          await write(tx, request, revoking);
          return revoking;
        }
        return allocation;
      });
    },

    /** Call only after authoritative deletion of the exact native ID, not a label miss. */
    async confirmDeleted(request: SandboxRequest, id: string) {
      const parsed = nativeId.parse(id);
      await database.transaction(async (tx) => {
        const { allocation } = await locked(tx, request, true);
        if (allocation?.state === 'revoked') return;
        if (allocation?.state !== 'revoking' || allocation.nativeId !== parsed) {
          throw new Error('Native sandbox deletion receipt mismatch.');
        }
        await write(tx, request, { state: 'revoked' });
      });
    },
  };
}

import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { createProductContractService } from '@/features/product-contracts/server/service';
import { studioCapabilityRequestKey } from '@/features/product-contracts/server/studio-capability-keys';
import { studioCpuRenderOutputIdentity } from '@/features/product-contracts/server/studio-cpu-render-provenance';
import type { Database } from '@/shared/db';
import { productContracts, productContractUsage, productEngagements, sharedJobs, studioMediaJobs } from '@/shared/db/schema';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';

const review = z.strictObject({ jobId: z.uuid(), contractId: z.uuid(),
  evidenceRef: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/),
  disposition: z.enum(['no-usage', 'not-dispatched', 'recorded-usage']) });

/** Privileged operator review only. The reviewer must independently establish
 * that the worker/provider stopped. Unknown usage remains held. */
export async function reconcileStudioCancellation(database: Database, raw: unknown, actor: string) {
  const input = review.parse(raw);
  if (!review.shape.evidenceRef.safeParse(actor).success) throw new Error('Cancellation review unavailable.');
  const [row] = await database.select({ job: sharedJobs, control: studioMediaJobs, engagementId: productEngagements.id })
    .from(studioMediaJobs).innerJoin(sharedJobs, eq(sharedJobs.id, studioMediaJobs.jobId))
    .innerJoin(productContracts, eq(productContracts.id, studioMediaJobs.contractId))
    .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
    .where(and(eq(studioMediaJobs.jobId, input.jobId), eq(studioMediaJobs.contractId, input.contractId),
      eq(sharedJobs.product, 'studio'), eq(productEngagements.productKey, 'studio'),
      eq(productEngagements.tenantId, sharedJobs.tenantId))).limit(1);
  if (!row?.control.cancelRequestedAt || row.job.state.status !== 'reconcile' || !row.job.state.token) {
    throw new Error('Cancellation reconciliation unavailable.');
  }
  const { job } = row;
  const key = job.operation === 'studio-cpu-render-v1'
    ? studioCpuRenderOutputIdentity({ tenantId: job.tenantId, projectId: job.projectId, contractId: input.contractId, jobId: job.id }).requestKey
    : job.operation === 'studio-video-v1'
      ? studioCapabilityRequestKey(job.projectId, 'video:' + job.id + ':' + job.state.attempts)
      : job.operation === 'studio-speech-v1'
        ? studioCapabilityRequestKey(job.projectId, 'speech-job-' + job.id) : null;
  if (!key && job.operation !== 'studio-cpu-probe-v1') throw new Error('Cancellation operation unavailable.');
  const scope = { productKey: 'studio' as const, tenantId: job.tenantId, engagementId: row.engagementId };
  const ledger = createProductContractService(database);
  const [hold] = key ? await database.select().from(productContractUsage).where(and(
    eq(productContractUsage.contractId, input.contractId), eq(productContractUsage.requestKey, key))).limit(1) : [];
  if (input.disposition === 'no-usage') {
    if (hold) throw new Error('Usage exists for this cancellation.');
  } else if (!hold || !key) throw new Error('Cancellation usage unavailable.');
  else if (input.disposition === 'not-dispatched') {
    if (hold.providerReceipt || !['held', 'released'].includes(hold.status)) throw new Error('Dispatch evidence conflicts.');
    await ledger.settleUsage(scope, input.contractId, key, { status: 'not-dispatched' });
  } else {
    if (!hold.providerReceipt || !['held', 'settled'].includes(hold.status)) throw new Error('Recorded usage unavailable.');
    await ledger.settleRecordedCapability(scope, input.contractId, key);
  }
  // Persist the review before releasing the lease/GPU slot. A stale token
  // cannot finalize a newer claim.
  const [reviewed] = await database.update(studioMediaJobs).set({ result: {
    cancellationReview: { evidenceRef: input.evidenceRef, disposition: input.disposition, reviewedBy: actor,
      reviewedAt: new Date().toISOString() },
  } }).where(and(eq(studioMediaJobs.jobId, job.id), eq(studioMediaJobs.contractId, input.contractId))).returning({ id: studioMediaJobs.jobId });
  if (!reviewed) throw new Error('Cancellation review unavailable.');
  const jobs = createPostgresJobDelivery(database, { maxAttempts: 3, leaseMs: 600_000, retryDelayMs: 30_000 });
  const finalized = await jobs.finalizeReconciledJob({ product: 'studio', tenantId: job.tenantId, projectId: job.projectId },
    job.id, row.job.state.token, 'failed');
  if (!finalized) throw new Error('Cancellation lease changed.');
  return { jobId: job.id, state: 'cancelled' };
}

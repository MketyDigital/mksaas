import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { createStudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';
import { productTerms } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { productContracts, productEngagements, sharedJobs, studioMediaJobs } from '@/shared/db/schema';
import type { JobHandler, JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';

import { loadStudioCpuProbePlan } from './studio-cpu-probe-plan-store';
import { loadStudioCpuRenderPlan } from './studio-cpu-render-plan-store';
import { loadStudioVideoPlan } from './studio-video-plan-store';

const inputSchema = z.strictObject({ tenantId: z.uuid(), projectId: z.uuid(), contractId: z.uuid(), jobId: z.uuid() });
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Cancellation fences a leased job immediately. It retains the lease token
 * and any commercial/GPU hold for independent reconciliation. */
export function createStudioMediaCancellation(database: Database, request: NextRequest) {
  const authorize = createStudioWorkAuthorizer({ database, request });
  return async (raw: unknown, signal: AbortSignal) => {
    const input = inputSchema.parse(raw);
    signal.throwIfAborted();
    const [job] = await database.select().from(sharedJobs).where(and(eq(sharedJobs.id, input.jobId),
      eq(sharedJobs.tenantId, input.tenantId), eq(sharedJobs.projectId, input.projectId), eq(sharedJobs.product, 'studio'))).limit(1);
    if (!job) throw new Error('Studio job unavailable.');
    let contractId: string | undefined;
    let capability: string;
    if (job.operation === 'studio-cpu-render-v1') {
      contractId = (await loadStudioCpuRenderPlan(database, job.id, input.tenantId, input.projectId))?.contractId;
      capability = 'video-render';
    } else if (job.operation === 'studio-cpu-probe-v1') {
      contractId = (await loadStudioCpuProbePlan(database, job.id, input.tenantId, input.projectId))?.contractId;
      capability = 'video-analysis';
    } else if (job.operation === 'studio-video-v1') {
      contractId = (await loadStudioVideoPlan(database, job.id, input.tenantId, input.projectId))?.plan.contractId;
      capability = 'video-generation';
    } else throw new Error('Studio job unavailable.');
    if (contractId !== input.contractId) throw new Error('Studio job agreement mismatch.');
    const [agreement] = await database.select({ contract: productContracts, engagementId: productEngagements.id })
      .from(productContracts).innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
      .where(and(eq(productContracts.id, input.contractId), eq(productEngagements.tenantId, input.tenantId),
        eq(productEngagements.productKey, 'studio'))).limit(1);
    if (!agreement) throw new Error('Studio agreement unavailable.');
    await authorize({ contract: { productKey: 'studio', tenantId: input.tenantId, engagementId: agreement.engagementId },
      contractId, scope: { product: 'studio', tenantId: input.tenantId, projectId: input.projectId },
      capability, rateVersion: productTerms.parse(agreement.contract.terms).rateVersion, artifactIds: [] });
    const control = { ...input, operation: job.operation, requestSha256: job.requestSha256, idempotencyKey: job.idempotencyKey };
    const planSha256 = hash(control);
    signal.throwIfAborted();
    return database.transaction(async tx => {
      const [current] = await tx.select().from(sharedJobs).where(eq(sharedJobs.id, job.id)).for('update');
      if (!current || current.product !== 'studio' || current.tenantId !== input.tenantId ||
        current.projectId !== input.projectId || current.operation !== job.operation ||
        current.requestSha256 !== job.requestSha256 || current.idempotencyKey !== job.idempotencyKey) {
        throw new Error('Studio job changed.');
      }
      if (current.state.status === 'completed' || current.state.status === 'failed') {
        const [existing] = await tx.select().from(studioMediaJobs).where(eq(studioMediaJobs.jobId, job.id)).limit(1);
        return { jobId: job.id, state: existing?.cancelRequestedAt && current.state.status === 'failed' ? 'cancelled' : current.state.status };
      }
      await tx.insert(studioMediaJobs).values({ jobId: job.id, contractId: input.contractId, kind: 'control',
        planSha256, plan: control, cancelRequestedAt: new Date() }).onConflictDoNothing();
      const [stored] = await tx.select().from(studioMediaJobs).where(eq(studioMediaJobs.jobId, job.id)).limit(1);
      if (!stored || stored.contractId !== input.contractId || stored.kind !== 'control' || stored.planSha256 !== planSha256) {
        throw new Error('Studio cancellation conflict.');
      }
      if (current.state.status === 'queued') {
        await tx.update(sharedJobs).set({ state: { status: 'failed', attempts: current.state.attempts },
          deliveryAt: null, leaseUntil: null }).where(eq(sharedJobs.id, job.id));
        return { jobId: job.id, state: 'cancelled' };
      }
      if (current.state.status === 'leased') {
        await tx.update(sharedJobs).set({ state: { status: 'reconcile', attempts: current.state.attempts,
          token: current.state.token }, deliveryAt: null, leaseUntil: null }).where(eq(sharedJobs.id, job.id));
      }
      return { jobId: job.id, state: 'cancelling' };
    });
  };
}

/** Stop local work promptly when cancellation is requested. Fencing the
 * database lease remains authoritative if the worker loses connectivity. */
export function withStudioMediaCancellation(database: Pick<Database, 'select'>, registration: JobHandlerRegistration): JobHandlerRegistration {
  const wrap = (handler: JobHandler): JobHandler => async (job, signal, inputs) => {
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    async function check() {
      try {
        const [row] = await database.select({ cancelled: studioMediaJobs.cancelRequestedAt }).from(studioMediaJobs)
          .where(eq(studioMediaJobs.jobId, job.id)).limit(1);
        if (row?.cancelled) controller.abort();
      } catch { controller.abort(); }
      if (!finished && !combined.aborted) timer = setTimeout(() => { void check(); }, 1000);
    }
    try {
      await check();
      if (combined.aborted) return 'unknown';
      return await handler(job, combined, inputs);
    } finally {
      finished = true;
      if (timer) clearTimeout(timer);
    }
  };
  if (typeof registration === 'function') return wrap(registration);
  // Paid registrations need their own admission-aware cancellation wrapper.
  if ('reserve' in registration) throw new Error('Unsupported Studio cancellation registration.');
  return { ...registration, execute: wrap(registration.execute) };
}

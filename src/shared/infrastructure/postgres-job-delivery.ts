import { and, eq, inArray, lte, sql } from 'drizzle-orm';

import type { Database } from '@/shared/db';
import { sharedGpuSlots as slots } from '@/shared/db/schema/shared-gpu-slots';
import { sharedJobs as jobs } from '@/shared/db/schema/shared-jobs';

import {
  claimJob,
  type JobAdmission,
  type JobDelivery,
  type JobState,
  type LeasePolicy,
  parseJobMessage,
  reconcileJobLease,
  settleJob,
} from './job-delivery';

import { jobInputsDigest, jobInputsSchema } from './job-inputs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const deliveryRetryMs = 60_000;

function columns(state: JobState) {
  return {
    state,
    deliveryAt: state.status === 'queued' ? new Date(state.availableAt) : null,
    leaseUntil: state.status === 'leased' ? new Date(state.expiresAt) : null,
  };
}

export function createPostgresJobDelivery(
  db: Pick<Database, 'transaction' | 'insert' | 'select' | 'update'>,
  policy: LeasePolicy,
  gpuPolicy: { allowT4: boolean } = { allowT4: false },
) {
  if (
    !Number.isInteger(policy.maxAttempts) ||
    policy.maxAttempts < 1 ||
    policy.maxAttempts > 20 ||
    ![policy.leaseMs, policy.retryDelayMs].every((n) => Number.isInteger(n) && n >= 1000 && n <= 3_600_000)
  ) {
    throw new Error('Invalid job lease policy.');
  }

  async function transition(
    id: string,
    next: (state: JobState, now: number, job: typeof jobs.$inferSelect) => JobState | null,
    releaseToken?: string,
  ) {
    if (!uuid.test(id)) throw new Error('Invalid shared job ID.');
    return db.transaction(async (tx) => {
      const [job] = await tx.select().from(jobs).where(eq(jobs.id, id)).for('update');
      if (!job) return null;
      const [{ now }] = await tx
        .select({ now: sql<string>`floor(extract(epoch from clock_timestamp()) * 1000)::text` })
        .from(jobs)
        .where(eq(jobs.id, id));
      const state = next(job.state, Number(now), job);
      if (!state) return null;
      await tx.update(jobs).set(columns(state)).where(eq(jobs.id, id));
      if (releaseToken && state.status !== 'reconcile') {
        await tx.delete(slots).where(and(eq(slots.jobId, id), eq(slots.leaseToken, releaseToken)));
      }
      return { ...job, ...columns(state), transitionTimeMs: Number(now) };
    });
  }

  return {
    /** Scoped read-only lookup; does not create or dispatch a job. */
    async findByRequest(input: JobAdmission) {
      const { scope, operation, idempotencyKey, requestSha256 } = input;
      const [job] = await db.select().from(jobs).where(and(
        eq(jobs.tenantId, scope.tenantId),
        eq(jobs.projectId, scope.projectId),
        eq(jobs.product, scope.product),
        eq(jobs.operation, operation),
        eq(jobs.idempotencyKey, idempotencyKey),
      )).limit(1);
      if (job && job.requestSha256 !== requestSha256) throw new Error('Shared job request digest mismatch.');
      return job ?? null;
    },
    async submit(input: JobAdmission & { inputs?: unknown }) {
      const { scope, operation, idempotencyKey, requestSha256 } = input;
      if (
        !/^[a-z][a-z0-9-]{0,63}$/.test(operation) ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(idempotencyKey) ||
        !/^[a-f0-9]{64}$/.test(requestSha256)
      ) {
        throw new Error('Invalid shared job request.');
      }
      const inputs = input.inputs === undefined ? null : jobInputsSchema.parse(input.inputs);
      if (inputs && (await jobInputsDigest(inputs)) !== requestSha256) {
        throw new Error('Shared job input digest does not match.');
      }
      const state = { status: 'queued', attempts: 0, availableAt: 0 } as const;
      const [created] = await db
        .insert(jobs)
        .values({
          ...scope,
          operation,
          idempotencyKey,
          requestSha256,
          inputs,
          ...columns(state),
        })
        .onConflictDoNothing({
          target: [jobs.tenantId, jobs.projectId, jobs.product, jobs.operation, jobs.idempotencyKey],
        })
        .returning();
      if (created) return created;
      const [existing] = await db
        .select()
        .from(jobs)
        .where(
          and(
            eq(jobs.tenantId, scope.tenantId),
            eq(jobs.projectId, scope.projectId),
            eq(jobs.product, scope.product),
            eq(jobs.operation, operation),
            eq(jobs.idempotencyKey, idempotencyKey),
          ),
        );
      if (!existing || existing.requestSha256 !== requestSha256 || Boolean(existing.inputs) !== Boolean(inputs))
        throw new Error('Shared job request conflicts with its prior submission.');
      return existing;
    },

    async relay(delivery: JobDelivery, batchSize = 20, routes?: ReadonlySet<string>) {
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100)
        throw new Error('Invalid job delivery batch size.');
      const batch = await db.transaction(async (tx) => {
        const due = await tx
          .select({ id: jobs.id })
          .from(jobs)
          .where(and(
            lte(jobs.deliveryAt, sql`clock_timestamp()`),
            routes && inArray(sql<string>`${jobs.product} || ':' || ${jobs.operation}`, [...routes]),
          ))
          .orderBy(jobs.deliveryAt)
          .limit(batchSize)
          .for('update', { skipLocked: true });
        for (const job of due)
          await tx
            .update(jobs)
            .set({
              deliveryAt: sql`clock_timestamp() + (${deliveryRetryMs} * interval '1 millisecond')`,
            })
            .where(eq(jobs.id, job.id));
        return due;
      });
      const sent = await Promise.allSettled(batch.map(async ({ id }) => delivery.enqueue({ version: 1, jobId: id })));
      return { sent: sent.filter(({ status }) => status === 'fulfilled').length, attempted: batch.length };
    },

    async claim(message: unknown, routes?: ReadonlySet<string>) {
      const { jobId } = parseJobMessage(message);
      const token = crypto.randomUUID();
      const job = await transition(jobId, (state, now, row) => {
        if (routes && !routes.has(`${row.product}:${row.operation}`)) return null;
        return claimJob(state, policy, now, token);
      });
      return job?.state.status === 'leased' ? { ...job, state: job.state } : null;
    },

    async reserveGpu(jobId: string, token: string, accelerator: 'a100' | 't4') {
      if (
        !uuid.test(jobId) ||
        !uuid.test(token) ||
        (accelerator !== 'a100' && (accelerator !== 't4' || !gpuPolicy.allowT4))
      ) {
        throw new Error('Invalid or disabled GPU reservation.');
      }
      return db.transaction(async (tx) => {
        const [job] = await tx.select().from(jobs).where(eq(jobs.id, jobId)).for('update');
        if (!job || job.state.status !== 'leased' || job.state.token !== token) return 'stale' as const;
        const [{ now }] = await tx
          .select({ now: sql<string>`floor(extract(epoch from clock_timestamp()) * 1000)::text` })
          .from(jobs)
          .where(eq(jobs.id, jobId));
        if (Number(now) >= job.state.expiresAt) return 'stale' as const;

        // Omit a conflict target so both global capacity and per-job ownership apply.
        const [created] = await tx
          .insert(slots)
          .values({ accelerator, jobId, leaseToken: token })
          .onConflictDoNothing()
          .returning({ accelerator: slots.accelerator });
        if (created) return 'reserved' as const;
        // A hold for this job could already have authorized provider work.
        // Distinguish it from contention, which is safe to retry.
        const [held] = await tx.select({ jobId: slots.jobId }).from(slots).where(eq(slots.jobId, jobId));
        return held ? ('already-held' as const) : ('unavailable' as const);
      });
    },

    /** Only a trusted reconciliation worker may call this after confirming the provider stopped. */
    async releaseReconciledGpu(jobId: string, token: string) {
      if (!uuid.test(jobId) || !uuid.test(token)) throw new Error('Invalid GPU reconciliation identity.');
      return db.transaction(async (tx) => {
        const [job] = await tx.select({ state: jobs.state }).from(jobs).where(eq(jobs.id, jobId)).for('update');
        if (job?.state.status !== 'reconcile') return false;
        const [released] = await tx
          .delete(slots)
          .where(and(eq(slots.jobId, jobId), eq(slots.leaseToken, token)))
          .returning({ accelerator: slots.accelerator });
        return Boolean(released);
      });
    },

    settle(jobId: string, token: string, result: Parameters<typeof settleJob>[4]) {
      // For GPU handlers, terminal outcomes require confirmation that provider work has stopped.
      return transition(jobId, (state, now) => settleJob(state, policy, now, token, result), token);
    },

    /** For trusted workers after verifying terminal provider evidence and completing any accounting. */
    finalizeReconciledJob(
      scope: JobAdmission['scope'],
      jobId: string,
      token: string,
      outcome: 'completed' | 'failed',
    ) {
      if (!uuid.test(token) || (outcome !== 'completed' && outcome !== 'failed')) {
        throw new Error('Invalid job reconciliation result.');
      }
      return transition(
        jobId,
        (state, now, job) =>
          (state.status === 'reconcile' || (state.status === 'leased' && now >= state.expiresAt)) &&
          state.token === token &&
          job.tenantId === scope.tenantId &&
          job.projectId === scope.projectId &&
          job.product === scope.product
            ? { status: outcome, attempts: state.attempts }
            : null,
        token,
      );
    },

    async reconcileExpired(batchSize = 20) {
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100)
        throw new Error('Invalid job recovery batch size.');
      const expired = await db
        .select({ id: jobs.id })
        .from(jobs)
        .where(lte(jobs.leaseUntil, sql`clock_timestamp()`))
        .orderBy(jobs.leaseUntil)
        .limit(batchSize);
      let recovered = 0;
      for (const job of expired) {
        if (
          await transition(job.id, (state, now) =>
            state.status === 'leased' && now >= state.expiresAt
              ? reconcileJobLease(state)
              : null,
          )
        )
          recovered++;
      }
      return recovered;
    },
  };
}

import { createHash } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { sharedJobs, studioCpuProbePlans } from '@/shared/db/schema';
import { type JobInputs, jobInputsDigest } from '@/shared/infrastructure/job-inputs';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';

const uuid = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const sourceSchema = z.strictObject({
  artifactId: uuid, revisionId: uuid, rightsDecisionId: uuid, termsSha256: digest,
  sha256: digest, byteLength: z.number().int().positive().max(96_000_000),
  contentType: z.enum(['video/mp4', 'audio/wav']),
});
const planSchema = z.strictObject({
  contractId: uuid, tenantId: uuid, projectId: uuid, source: sourceSchema,
});
const inspectionSchema = z.strictObject({
  durationMs: z.number().int().positive().max(1_800_000),
  preset: z.enum(['standard-video', 'standard-audio']),
  version: z.literal('cpu-probe-v1'),
});
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function prepareStudioCpuProbePlan(raw: unknown) {
  const plan = planSchema.parse(raw);
  const inputs: JobInputs = { version: 1, artifacts: [{
    role: 'source', artifactId: plan.source.artifactId, revisionId: plan.source.revisionId, sha256: plan.source.sha256,
  }] };
  const requestSha256 = await jobInputsDigest(inputs);
  const admission = {
    scope: { product: 'studio' as const, tenantId: plan.tenantId, projectId: plan.projectId },
    operation: 'studio-cpu-probe-v1',
    idempotencyKey: 'probe-' + hash([plan.contractId, plan.tenantId, plan.projectId, plan.source]),
    requestSha256,
  };
  return { plan, planSha256: hash(plan), requestSha256, inputs, admission };
}

/** Internal-only durable plan creation. Callers must resolve an approved source
 * and authorize this exact contract/project before calling the transaction.
 */
export async function enqueueStudioCpuProbe(database: Database, raw: unknown,
  authorize: (plan: z.infer<typeof planSchema>) => Promise<void>) {
  const prepared = await prepareStudioCpuProbePlan(raw);
  await authorize(prepared.plan);
  return database.transaction(async (tx) => {
    await authorize(prepared.plan);
    const jobs = createPostgresJobDelivery(tx, { maxAttempts: 3, leaseMs: 120_000, retryDelayMs: 30_000 });
    const job = await jobs.submit({ ...prepared.admission, inputs: prepared.inputs });
    await tx.insert(studioCpuProbePlans).values({
      jobId: job.id, contractId: prepared.plan.contractId, planSha256: prepared.planSha256, plan: prepared.plan,
    }).onConflictDoNothing();
    const [stored] = await tx.select().from(studioCpuProbePlans).where(eq(studioCpuProbePlans.jobId, job.id));
    if (!stored || stored.contractId !== prepared.plan.contractId || stored.planSha256 !== prepared.planSha256) {
      throw new Error('CPU probe plan conflict.');
    }
    return { jobId: job.id, status: job.state.status };
  });
}

export async function loadStudioCpuProbePlan(database: Pick<Database, 'select'>,
  jobId: string, tenantId: string, projectId: string) {
  const [row] = await database.select({ stored: studioCpuProbePlans, job: sharedJobs }).from(studioCpuProbePlans)
    .innerJoin(sharedJobs, eq(sharedJobs.id, studioCpuProbePlans.jobId))
    .where(and(eq(sharedJobs.id, jobId), eq(sharedJobs.tenantId, tenantId), eq(sharedJobs.projectId, projectId),
      eq(sharedJobs.product, 'studio'), eq(sharedJobs.operation, 'studio-cpu-probe-v1')));
  if (!row) return null;
  const prepared = await prepareStudioCpuProbePlan(row.stored.plan);
  if (row.stored.contractId !== prepared.plan.contractId || row.stored.planSha256 !== prepared.planSha256 ||
      row.job.requestSha256 !== prepared.requestSha256 || row.job.idempotencyKey !== prepared.admission.idempotencyKey) {
    throw new Error('CPU probe plan integrity mismatch.');
  }
  return { contractId: prepared.plan.contractId, requestSha256: prepared.requestSha256,
    planSha256: prepared.planSha256, source: prepared.plan.source };
}

/** Result is write-once and bound to both the leased job request and immutable
 * plan. Replays may confirm the identical result; they cannot replace it.
 */
export async function persistStudioCpuProbeResult(database: Pick<Database, 'transaction'>, input: {
  jobId: string; leaseToken: string; requestSha256: string; planSha256: string; source: unknown; inspection: unknown;
}) {
  const inspection = inspectionSchema.parse(input.inspection);
  return database.transaction(async (tx) => {
    const [row] = await tx.select({ stored: studioCpuProbePlans, job: sharedJobs }).from(studioCpuProbePlans)
      .innerJoin(sharedJobs, eq(sharedJobs.id, studioCpuProbePlans.jobId))
      .where(and(eq(sharedJobs.id, input.jobId), eq(sharedJobs.product, 'studio'),
        eq(sharedJobs.operation, 'studio-cpu-probe-v1'), eq(sharedJobs.requestSha256, input.requestSha256),
        sql`${sharedJobs.state}->>'status' = 'leased'`, sql`${sharedJobs.state}->>'token' = ${input.leaseToken}`,
        gt(sharedJobs.leaseUntil, sql`clock_timestamp()`), eq(studioCpuProbePlans.planSha256, input.planSha256))).for('update');
    if (!row) throw new Error('CPU probe result scope mismatch.');
    const storedPlan = planSchema.parse(row.stored.plan);
    if (JSON.stringify(storedPlan.source) !== JSON.stringify(sourceSchema.parse(input.source)) ||
        (storedPlan.source.contentType === 'audio/wav') !== (inspection.preset === 'standard-audio')) {
      throw new Error('CPU probe result plan mismatch.');
    }
    if (row.stored.result) {
      if (JSON.stringify(inspectionSchema.parse(row.stored.result)) !== JSON.stringify(inspection)) {
        throw new Error('CPU probe result conflict.');
      }
      return;
    }
    const [updated] = await tx.update(studioCpuProbePlans)
      .set({ result: inspection, completedAt: new Date() })
      .where(and(eq(studioCpuProbePlans.jobId, input.jobId), isNull(studioCpuProbePlans.result)))
      .returning({ jobId: studioCpuProbePlans.jobId });
    if (!updated) throw new Error('CPU probe result write conflict.');
  });
}


/** Read the durable FFprobe result only after the shared job settles. Returning
 * null for queued/leased work lets a caller report pending without trusting
 * worker timing or accepting a partial result. A completed job without its
 * write-once result is an integrity error.
 */
/** Internal result lookup. The caller must authorize the agreement and current media rights. */
export async function readStudioCpuProbeResult(database: Pick<Database, 'select'>, input: {
  jobId: string;
  tenantId: string;
  projectId: string;
  contractId: string;
}) {
  const [row] = await database.select({ stored: studioCpuProbePlans, job: sharedJobs })
    .from(studioCpuProbePlans)
    .innerJoin(sharedJobs, eq(sharedJobs.id, studioCpuProbePlans.jobId))
    .where(and(eq(sharedJobs.id, input.jobId), eq(sharedJobs.tenantId, input.tenantId),
      eq(sharedJobs.projectId, input.projectId), eq(sharedJobs.product, 'studio'),
      eq(sharedJobs.operation, 'studio-cpu-probe-v1'), eq(studioCpuProbePlans.contractId, input.contractId)));
  if (!row || row.stored.contractId !== input.contractId) return null;

  const prepared = await prepareStudioCpuProbePlan(row.stored.plan);
  if (prepared.plan.contractId !== input.contractId || prepared.plan.tenantId !== input.tenantId ||
      prepared.plan.projectId !== input.projectId ||
      row.stored.planSha256 !== prepared.planSha256 ||
      row.job.requestSha256 !== prepared.requestSha256 ||
      row.job.idempotencyKey !== prepared.admission.idempotencyKey) {
    throw new Error('CPU probe result integrity mismatch.');
  }

  if (row.job.state.status === 'failed') {
    if (row.stored.result !== null && row.stored.result !== undefined) {
      throw new Error('Failed CPU probe job has a stored result.');
    }
    return { state: 'failed' as const };
  }
  if (row.job.state.status !== 'completed') {
    if (row.stored.result !== null && row.stored.result !== undefined) {
      throw new Error('CPU probe result is not attached to a completed job.');
    }
    return { state: 'pending' as const };
  }
  if (!row.stored.result || !row.stored.completedAt) {
    throw new Error('Completed CPU probe result is unavailable.');
  }

  return {
    state: 'completed' as const,
    contractId: prepared.plan.contractId,
    tenantId: prepared.plan.tenantId,
    projectId: prepared.plan.projectId,
    source: prepared.plan.source,
    planSha256: prepared.planSha256,
    inspection: inspectionSchema.parse(row.stored.result),
    completedAt: row.stored.completedAt,
  };
}

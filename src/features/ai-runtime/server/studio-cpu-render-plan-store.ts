import { createHash } from 'node:crypto';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { sharedJobs, studioCpuRenderPlans } from '@/shared/db/schema';
import { type JobInputs, jobInputsDigest } from '@/shared/infrastructure/job-inputs';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';
import { cpuProcessingSchema, planCpuProcessing } from '@/shared/media/cpu-processing';

const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const planSchema = z.strictObject({
  contractId: id,
  tenantId: id,
  projectId: id,
  request: cpuProcessingSchema,
});
const resultSchema = z.strictObject({
  artifactId: id,
  status: z.literal('rights-review-required'),
  sha256: digest,
  contentType: z.enum(['image/png', 'video/mp4']),
  durationMs: z.number().int().nonnegative().max(1_800_000),
  version: z.literal('cpu-processing-v1'),
  compute: z.literal('cpu'),
});
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function prepareStudioCpuRenderPlan(raw: unknown) {
  const plan = planSchema.parse(raw);
  const sources = planCpuProcessing(plan.request).sources;
  const inputs: JobInputs = {
    version: 1,
    artifacts: sources.map((source, index) => ({
      role: 'source-' + index,
      artifactId: source.artifactId,
      revisionId: source.revisionId,
      sha256: source.sha256,
    })),
  };
  const requestSha256 = await jobInputsDigest(inputs);
  const planSha256 = hash(plan);
  const admission = {
    scope: { product: 'studio' as const, tenantId: plan.tenantId, projectId: plan.projectId },
    operation: 'studio-cpu-render-v1',
    idempotencyKey: 'render-' + planSha256,
    requestSha256,
  };
  return { plan, planSha256, requestSha256, inputs, admission };
}

/** Internal-only durable plan creation. The caller must validate the active
 * contract, source rights and processing allowance before admission.
 */
export async function enqueueStudioCpuRender(database: Database, raw: unknown,
  authorize: (plan: z.infer<typeof planSchema>) => Promise<void>) {
  const prepared = await prepareStudioCpuRenderPlan(raw);
  await authorize(prepared.plan);
  return database.transaction(async (tx) => {
    await authorize(prepared.plan);
    const jobs = createPostgresJobDelivery(tx, { maxAttempts: 3, leaseMs: 300_000, retryDelayMs: 30_000 });
    const job = await jobs.submit({ ...prepared.admission, inputs: prepared.inputs });
    await tx.insert(studioCpuRenderPlans).values({
      jobId: job.id,
      contractId: prepared.plan.contractId,
      planSha256: prepared.planSha256,
      plan: prepared.plan,
    }).onConflictDoNothing();
    const [stored] = await tx.select().from(studioCpuRenderPlans).where(eq(studioCpuRenderPlans.jobId, job.id));
    if (!stored || stored.contractId !== prepared.plan.contractId || stored.planSha256 !== prepared.planSha256) {
      throw new Error('CPU render plan conflict.');
    }
    return { jobId: job.id, status: job.state.status };
  });
}

export async function loadStudioCpuRenderPlan(database: Pick<Database, 'select'>,
  jobId: string, tenantId: string, projectId: string) {
  const [row] = await database.select({ stored: studioCpuRenderPlans, job: sharedJobs })
    .from(studioCpuRenderPlans)
    .innerJoin(sharedJobs, eq(sharedJobs.id, studioCpuRenderPlans.jobId))
    .where(and(eq(sharedJobs.id, jobId), eq(sharedJobs.tenantId, tenantId),
      eq(sharedJobs.projectId, projectId), eq(sharedJobs.product, 'studio'),
      eq(sharedJobs.operation, 'studio-cpu-render-v1')));
  if (!row) return null;
  const prepared = await prepareStudioCpuRenderPlan(row.stored.plan);
  if (row.stored.contractId !== prepared.plan.contractId ||
      row.stored.planSha256 !== prepared.planSha256 ||
      row.job.requestSha256 !== prepared.requestSha256 ||
      row.job.idempotencyKey !== prepared.admission.idempotencyKey) {
    throw new Error('CPU render plan integrity mismatch.');
  }
  return {
    contractId: prepared.plan.contractId,
    requestSha256: prepared.requestSha256,
    planSha256: prepared.planSha256,
    request: prepared.plan.request,
  };
}

/** Store a private output link under the active lease. The artifact itself is
 * immutable and stored separately; this write binds its ID and digest to the
 * exact render plan and job lease for later authorized retrieval.
 */
export async function persistStudioCpuRenderResult(database: Pick<Database, 'transaction'>, input: {
  jobId: string;
  leaseToken: string;
  requestSha256: string;
  planSha256: string;
  result: unknown;
}) {
  const result = resultSchema.parse(input.result);
  return database.transaction(async (tx) => {
    const [row] = await tx.select({ stored: studioCpuRenderPlans, job: sharedJobs })
      .from(studioCpuRenderPlans)
      .innerJoin(sharedJobs, eq(sharedJobs.id, studioCpuRenderPlans.jobId))
      .where(and(eq(sharedJobs.id, input.jobId), eq(sharedJobs.product, 'studio'),
        eq(sharedJobs.operation, 'studio-cpu-render-v1'), eq(sharedJobs.requestSha256, input.requestSha256),
        sql`${sharedJobs.state}->>'status' = 'leased'`, sql`${sharedJobs.state}->>'token' = ${input.leaseToken}`,
        gt(sharedJobs.leaseUntil, sql`clock_timestamp()`), eq(studioCpuRenderPlans.planSha256, input.planSha256)))
      .for('update');
    if (!row) throw new Error('CPU render result scope mismatch.');
    const prepared = await prepareStudioCpuRenderPlan(row.stored.plan);
    if (prepared.planSha256 !== input.planSha256 || prepared.requestSha256 !== input.requestSha256) {
      throw new Error('CPU render result plan mismatch.');
    }
    if (row.stored.result) {
      if (JSON.stringify(resultSchema.parse(row.stored.result)) !== JSON.stringify(result)) {
        throw new Error('CPU render result conflict.');
      }
      return;
    }
    const [updated] = await tx.update(studioCpuRenderPlans)
      .set({ result, completedAt: new Date() })
      .where(and(eq(studioCpuRenderPlans.jobId, input.jobId), isNull(studioCpuRenderPlans.result)))
      .returning({ jobId: studioCpuRenderPlans.jobId });
    if (!updated) throw new Error('CPU render result write conflict.');
  });
}

/** Internal result lookup. The caller must authorize the agreement and current media rights. */
export async function readStudioCpuRenderResult(database: Pick<Database, 'select'>, input: {
  jobId: string;
  tenantId: string;
  projectId: string;
  contractId: string;
}) {
  const [row] = await database.select({ stored: studioCpuRenderPlans, job: sharedJobs })
    .from(studioCpuRenderPlans)
    .innerJoin(sharedJobs, eq(sharedJobs.id, studioCpuRenderPlans.jobId))
    .where(and(eq(sharedJobs.id, input.jobId), eq(sharedJobs.tenantId, input.tenantId),
      eq(sharedJobs.projectId, input.projectId), eq(sharedJobs.product, 'studio'),
      eq(sharedJobs.operation, 'studio-cpu-render-v1'), eq(studioCpuRenderPlans.contractId, input.contractId)));
  if (!row || row.stored.contractId !== input.contractId) return null;
  const prepared = await prepareStudioCpuRenderPlan(row.stored.plan);
  if (prepared.plan.contractId !== input.contractId || prepared.plan.tenantId !== input.tenantId ||
      prepared.plan.projectId !== input.projectId ||
      row.stored.planSha256 !== prepared.planSha256 ||
      row.job.requestSha256 !== prepared.requestSha256 ||
      row.job.idempotencyKey !== prepared.admission.idempotencyKey) {
    throw new Error('CPU render result integrity mismatch.');
  }
  if (row.job.state.status === 'failed') {
    if (row.stored.result !== null && row.stored.result !== undefined) {
      throw new Error('Failed CPU render job has a stored output.');
    }
    return { state: 'failed' as const };
  }
  if (row.job.state.status !== 'completed') return { state: 'pending' as const };
  if (!row.stored.result || !row.stored.completedAt) throw new Error('Completed CPU render output is unavailable.');
  return { state: 'completed' as const, result: resultSchema.parse(row.stored.result), completedAt: row.stored.completedAt };
}

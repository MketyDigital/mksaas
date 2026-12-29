import { and, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';

import { createStudioArtifactRightsService } from '@/features/product-contracts/server/studio-artifact-rights';
import { productTerms } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { productContracts, productEngagements, sharedJobs } from '@/shared/db/schema';
import type { JobHandler, JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';
import { executeAndStoreCpuRender } from '@/shared/media/cpu-render-artifact';
import { planCpuProcessing } from '@/shared/media/cpu-processing';

import { runStudioDurableExport, type StudioLargeExportPolicy } from './studio-durable-export';
import { loadStudioCpuRenderPlan, persistStudioCpuRenderResult } from './studio-cpu-render-plan-store';
import { createStudioCpuRenderWorker } from './studio-cpu-render-worker';
import { createStudioPrivateMedia } from './studio-private-media';

const route = 'studio:studio-cpu-render-v1';
const enabled = () => process.env.MKETY_STUDIO_CPU_RENDER_ENABLED === 'true';
type Job = Parameters<JobHandler>[0];
type Plan = NonNullable<Awaited<ReturnType<typeof loadStudioCpuRenderPlan>>>;
type RenderResult = Awaited<ReturnType<typeof executeAndStoreCpuRender>>;
type AdmissionOutcome = { status: 'completed'; result: RenderResult } | { status: 'failed' };

export type StudioCpuRenderAdmissionHold = {
  /** Settle using the exact accepted operation tariff and durable measured result. */
  settle(outcome: AdmissionOutcome): Promise<void>;
  /** Release only when the worker proved dispatch did not start. */
  release(): Promise<void>;
  /** Keep the hold and accounting attempt available for operator reconciliation. */
  reconcile(knownOutcome?: AdmissionOutcome): Promise<void>;
};

export type StudioCpuRenderAdmission = {
  /** Must durably reserve this contract, job, and immutable plan before CPU work. */
  reserve(input: { job: Job; plan: Plan; signal: AbortSignal }): Promise<StudioCpuRenderAdmissionHold | null>;
};

async function assertContract(database: Database, input: { tenantId: string; projectId: string; contractId: string }) {
  const [row] = await database.select({ contract: productContracts, engagement: productEngagements })
    .from(productContracts)
    .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
    .where(and(eq(productContracts.id, input.contractId), eq(productEngagements.tenantId, input.tenantId),
      eq(productEngagements.productKey, 'studio'))).limit(1);
  const now = new Date();
  if (!row || row.contract.status !== 'active' || !row.contract.acceptedAt || !row.contract.provisionedAt ||
      row.contract.startsAt > now || row.contract.endsAt <= now) throw new Error('Studio render agreement unavailable.');
  const terms = productTerms.parse(row.contract.terms);
  if (!terms.studioProjectIds?.includes(input.projectId) || !terms.capabilities.includes('video-render')) {
    throw new Error('Studio render capability unavailable.');
  }
  return row.contract.termsSha256;
}

/**
 * Build-first shared-job registration for bounded CPU rendering. It is off by
 * default. Enabling it requires an injected durable commercial adapter; this
 * module has no default tariff and cannot dispatch an unreserved job.
 */
export function createStudioCpuRenderWorkerRegistration(
  database: Database,
  admission?: StudioCpuRenderAdmission,
  fetcher: typeof fetch = fetch,
  selectExportPolicy?: (job: Job, plan: Plan) => Promise<StudioLargeExportPolicy | null>,
): readonly [string, JobHandlerRegistration] | null {
  if (!enabled()) return null;
  if (!admission) throw new Error('Studio CPU render commercial admission unavailable.');
  if (!z.uuid().safeParse(process.env.MKETY_STUDIO_STORAGE_CLIENT_ID).success) {
    throw new Error('Dedicated Studio storage identity unavailable.');
  }

  const media = createStudioPrivateMedia(database, fetcher);
  const rights = createStudioArtifactRightsService(database);
  const currentLease = async (jobId: string, token: string) => {
    if (!z.uuid().safeParse(jobId).success || !z.uuid().safeParse(token).success) return false;
    const [row] = await database.select({ id: sharedJobs.id }).from(sharedJobs)
      .where(and(eq(sharedJobs.id, jobId), eq(sharedJobs.product, 'studio'), eq(sharedJobs.operation, 'studio-cpu-render-v1'),
        sql`${sharedJobs.state}->>'status' = 'leased'`, sql`${sharedJobs.state}->>'token' = ${token}`,
        gt(sharedJobs.leaseUntil, sql`clock_timestamp()`)));
    return Boolean(row);
  };
  const handler: JobHandler = async (job, signal, inputs) => {
    if (!enabled() || job.product !== 'studio' || job.operation !== 'studio-cpu-render-v1') return 'not-dispatched';
    signal.throwIfAborted();
    let plan: Plan | null;
    try { plan = await loadStudioCpuRenderPlan(database, job.id, job.tenantId, job.projectId); }
    catch { return 'unknown'; }
    if (!plan) return 'not-dispatched';

    let hold: StudioCpuRenderAdmissionHold | null;
    try { hold = await admission.reserve({ job, plan, signal }); }
    catch { return 'unknown'; }
    if (!hold) return 'not-dispatched';

    let knownOutcome: AdmissionOutcome | undefined;
    try {
      if (process.env.MKETY_STUDIO_LARGE_EXPORT_ENABLED === 'true' && planCpuProcessing(plan.request).output === 'output.mp4') {
        const exportPolicy = await selectExportPolicy?.(job, plan);
        if (!exportPolicy) { await hold.release(); return 'not-dispatched'; }
        const sources = planCpuProcessing(plan.request).sources;
        await runStudioDurableExport({ database, job, plan, policy: exportPolicy, signal, fetcher,
          async authorizeSources(stop) {
            const termsSha256 = await assertContract(database, { tenantId: job.tenantId, projectId: job.projectId, contractId: plan!.contractId });
            for (const source of sources) {
              const resolved = await rights.resolveUse({ scope: { product: 'studio', tenantId: job.tenantId, projectId: job.projectId },
                artifactId: source.artifactId, contractId: plan!.contractId, capability: 'video-render', termsSha256 });
              if (!resolved || resolved.revisionId !== source.revisionId || resolved.sha256 !== source.sha256 ||
                  resolved.rightsDecisionId !== source.rightsDecisionId || resolved.contentType !== ('contentType' in source ? source.contentType : 'video/mp4')) throw new Error('Approved export source unavailable.');
            }
            stop.throwIfAborted();
          },
          async readSource(source, stop) {
            const artifact = [...inputs.values()].find(candidate => candidate.revision.product === 'studio' &&
              candidate.revision.tenantId === job.tenantId && candidate.revision.projectId === job.projectId &&
              candidate.revision.artifactId === source.artifactId && candidate.revision.revisionId === source.revisionId && candidate.sha256 === source.sha256);
            if (!artifact) throw new Error('Pinned export source unavailable.');
            return new Uint8Array(await media.content.read(artifact, 24_000_000, stop));
          },
          async settle(result) { knownOutcome = { status: 'completed', result }; await hold!.settle(knownOutcome); },
        });
        return 'completed';
      }
      const worker = createStudioCpuRenderWorker({
        enabled,
        load: ({ id, tenantId, projectId }) => loadStudioCpuRenderPlan(database, id, tenantId, projectId),
        currentLease,
        authorizeOutput: (scope, stop) => assertContract(database, scope).then(() => stop.throwIfAborted()),
        authorizeSource: async (source, scope, stop) => {
          stop.throwIfAborted();
          const termsSha256 = await assertContract(database, scope);
          const resolved = await rights.resolveUse({
            scope: { product: 'studio', tenantId: scope.tenantId, projectId: scope.projectId },
            artifactId: source.artifactId, contractId: scope.contractId, capability: 'video-render', termsSha256,
          });
          if (!resolved || resolved.revisionId !== source.revisionId || resolved.sha256 !== source.sha256 ||
              resolved.rightsDecisionId !== source.rightsDecisionId || resolved.contentType !== ('contentType' in source ? source.contentType : 'video/mp4')) {
            throw new Error('Approved CPU render source unavailable.');
          }
          stop.throwIfAborted();
        },
        worker: {
          ffmpeg: process.env.MKETY_STUDIO_FFMPEG_PATH ?? '/usr/bin/ffmpeg',
          ffprobe: process.env.MKETY_STUDIO_FFPROBE_PATH ?? '/usr/bin/ffprobe',
          readSource: async (source, stop) => {
            const artifact = [...inputs.values()].find((candidate) =>
              candidate.revision.artifactId === source.artifactId && candidate.revision.revisionId === source.revisionId &&
              candidate.sha256 === source.sha256);
            if (!artifact) throw new Error('Pinned CPU render source unavailable.');
            return new Uint8Array(await media.content.read(artifact, 24_000_000, stop));
          },
        },
        storeOutput: ({ scope, output, signal: stop }) => media.content.store(scope, output, stop),
        persistOutput: async (input) => {
          await persistStudioCpuRenderResult(database, input);
          knownOutcome = { status: 'completed', result: input.result };
          await hold!.settle(knownOutcome);
        },
      });
      if (typeof worker !== 'function') {
        await hold.release();
        return 'not-dispatched';
      }
      const outcome = await worker(job, signal, inputs);
      if (outcome === 'not-dispatched') {
        await hold.release();
        return outcome;
      }
      if (outcome === 'failed') {
        knownOutcome = { status: 'failed' };
        await hold.settle(knownOutcome);
        return outcome;
      }
      if (outcome === 'completed' && knownOutcome?.status === 'completed') return outcome;
      await hold.reconcile(knownOutcome);
      return 'unknown';
    } catch {
      await hold.reconcile(knownOutcome).catch(() => {});
      return 'unknown';
    }
  };
  return [route, handler] as const;
}

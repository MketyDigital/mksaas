import { z } from 'zod';

import type { JobHandler, JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';
import { executeAndStoreCpuRender } from '@/shared/media/cpu-render-artifact';
import { cpuProcessingSchema, planCpuProcessing } from '@/shared/media/cpu-processing';
import { executeCpuProcessing } from '@/shared/media/cpu-executor';

const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const preparedSchema = z.strictObject({
  contractId: id,
  requestSha256: digest,
  planSha256: digest,
  request: cpuProcessingSchema,
});
type Source = ReturnType<typeof planCpuProcessing>['sources'][number];
type OutputScope = {
  product: 'studio';
  tenantId: string;
  projectId: string;
  contractId: string;
  operationKey: string;
};
type WorkerOptions = Omit<Parameters<typeof executeCpuProcessing>[1], 'signal' | 'authorize'>;
type RenderResult = Awaited<ReturnType<typeof executeAndStoreCpuRender>>;

/** Durable shared-job handler for the bounded CPU render plan. It receives only
 * pinned ready inputs from the shared job consumer and keeps results private
 * pending a separate rights-review and delivery decision.
 */
export function createStudioCpuRenderWorker(config: {
  enabled?: () => boolean;
  load(job: { id: string; tenantId: string; projectId: string }, signal: AbortSignal): Promise<unknown | null>;
  currentLease(jobId: string, token: string): Promise<boolean>;
  authorizeOutput(scope: OutputScope, signal: AbortSignal): Promise<void>;
  authorizeSource(source: Source, scope: OutputScope, signal: AbortSignal): Promise<void>;
  worker: WorkerOptions;
  storeOutput: Parameters<Parameters<typeof executeAndStoreCpuRender>[2]['storeOutput']>[0] extends never
    ? never
    : Parameters<typeof executeAndStoreCpuRender>[2]['storeOutput'];
  persistOutput(input: {
    jobId: string;
    leaseToken: string;
    requestSha256: string;
    planSha256: string;
    result: RenderResult;
    signal: AbortSignal;
  }): Promise<void>;
  execute?: typeof executeCpuProcessing;
}): JobHandlerRegistration {
  const handler: JobHandler = async (job, signal, inputs) => {
    if ((config.enabled?.() ?? process.env.MKETY_STUDIO_CPU_RENDER_ENABLED === 'true') === false ||
        job.product !== 'studio' || job.operation !== 'studio-cpu-render-v1') return 'not-dispatched';
    signal.throwIfAborted();

    const loaded = await config.load({ id: job.id, tenantId: job.tenantId, projectId: job.projectId }, signal);
    if (loaded === null) return 'not-dispatched';
    const prepared = preparedSchema.parse(loaded);
    if (prepared.requestSha256 !== job.requestSha256) return 'not-dispatched';
    const plan = planCpuProcessing(prepared.request);
    const pinned = [...inputs.values()];
    if (pinned.length !== plan.sources.length || plan.sources.some((source) => !pinned.some((artifact) =>
      artifact.revision.product === 'studio' && artifact.revision.tenantId === job.tenantId &&
      artifact.revision.projectId === job.projectId && artifact.revision.artifactId === source.artifactId &&
      artifact.revision.revisionId === source.revisionId && artifact.sha256 === source.sha256))) {
      return 'not-dispatched';
    }

    const scope: OutputScope = {
      product: 'studio',
      tenantId: job.tenantId,
      projectId: job.projectId,
      contractId: prepared.contractId,
      operationKey: 'studio-render-' + job.id,
    };
    let workerStarted = false;
    let outputStored = false;
    let outputStoreStarted = false;
    try {
      if (!await config.currentLease(job.id, job.state.token)) return 'not-dispatched';
      const result = await executeAndStoreCpuRender(prepared.request, scope, {
        worker: config.worker,
        signal,
        authorizeOutput: async (candidate) => {
          if (!await config.currentLease(job.id, job.state.token)) throw new Error('Render lease expired.');
          await config.authorizeOutput(candidate, signal);
        },
        authorizeSource: (source) => config.authorizeSource(source, scope, signal),
        storeOutput: async (input) => {
          outputStoreStarted = true;
          return config.storeOutput(input);
        },
        execute: async (...args) => {
          workerStarted = true;
          return (config.execute ?? executeCpuProcessing)(...args);
        },
      });
      outputStored = true;
      await config.persistOutput({
        jobId: job.id,
        leaseToken: job.state.token,
        requestSha256: job.requestSha256,
        planSha256: prepared.planSha256,
        result,
        signal,
      });
      return 'completed';
    } catch {
      return signal.aborted || outputStored || outputStoreStarted ? 'unknown' : workerStarted ? 'failed' : 'not-dispatched';
    }
  };
  return handler;
}

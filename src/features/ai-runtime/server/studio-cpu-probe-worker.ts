import { z } from 'zod';
import { createHash } from 'node:crypto';

import type { JobHandler, JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';
import type { PrivateArtifact } from '@/shared/infrastructure/private-artifacts';
import { probeCpuMedia, probeSeekableStudioVideo, probeStudioVideoStream } from '@/shared/media/cpu-executor';
import { STUDIO_MULTIPART_ANALYSIS_BYTES, studioAnalysisSourceSchema, studioManagedAnalysisEnabled } from '@/shared/media/studio-analysis-limits';
import type { StudioProbeBlockReader } from '@/shared/media/studio-seekable-probe';
import type { VideoIndexScope } from '@/shared/media/video-index-lifecycle';


const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const requestSchema = z.strictObject({
  contractId: id,
  requestSha256: digest,
  planSha256: digest,
  source: studioAnalysisSourceSchema,
});
type Source = z.infer<typeof requestSchema>['source'];
type Inspection = Awaited<ReturnType<typeof probeCpuMedia>>;
type ProbeScope = Pick<VideoIndexScope, 'product' | 'tenantId' | 'projectId' | 'contractId' | 'artifactId' | 'revisionId' | 'rightsDecisionId' | 'sourceSha256'> & {
  operationKey: string;
  planSha256: string;
};

/** Runs metadata probing only in the isolated shared CPU worker. Customer input
 * cannot supply duration or preset; both come from FFprobe and are persisted
 * only after lease and rights checks pass again.
 */
export function createStudioCpuProbeWorker(config: {
  enabled?: () => boolean;
  load(job: { id: string; tenantId: string; projectId: string }, signal: AbortSignal): Promise<unknown | null>;
  currentLease(jobId: string, token: string): Promise<boolean>;
  authorizeSource(source: Source, scope: ProbeScope, signal: AbortSignal): Promise<void>;
  readSource(source: Source, artifact: PrivateArtifact, scope: ProbeScope, signal: AbortSignal): Promise<Uint8Array>;
  openLargeSource?(source: Source, artifact: PrivateArtifact, scope: ProbeScope, signal: AbortSignal): Promise<ReadableStream<Uint8Array>>;
  openSeekableSource?(input: {
    artifact: PrivateArtifact; contractId: string; signal: AbortSignal;
    authorizeCurrentLeaseAndSource(signal: AbortSignal): Promise<void>;
  }): Promise<{ byteLength: number; readVerifiedBlock: StudioProbeBlockReader; signal: AbortSignal }>;
  ffprobe: string;
  persist(input: {
    jobId: string;
    leaseToken: string;
    requestSha256: string;
    scope: ProbeScope;
    source: Source;
    inspection: Inspection;
    signal: AbortSignal;
  }): Promise<void>;
  probe?: typeof probeCpuMedia;
}): JobHandlerRegistration {
  const handler: JobHandler = async (job, signal, inputs) => {
    if ((config.enabled?.() ?? process.env.MKETY_STUDIO_CPU_PROBE_ENABLED === 'true') === false ||
      job.product !== 'studio' || job.operation !== 'studio-cpu-probe-v1') return 'not-dispatched';
    signal.throwIfAborted();
    const loaded = await config.load({ id: job.id, tenantId: job.tenantId, projectId: job.projectId }, signal);
    if (loaded === null) return 'not-dispatched';
    const prepared = requestSchema.parse(loaded);
    if (prepared.requestSha256 !== job.requestSha256 || inputs.size !== 1) return 'not-dispatched';
    const artifact = inputs.get('source') as PrivateArtifact | undefined;
    if (!artifact || artifact.revision.product !== 'studio' || artifact.revision.tenantId !== job.tenantId ||
      artifact.revision.projectId !== job.projectId || artifact.revision.artifactId !== prepared.source.artifactId ||
      artifact.revision.revisionId !== prepared.source.revisionId || artifact.sha256 !== prepared.source.sha256 ||
      artifact.byteLength !== prepared.source.byteLength || artifact.contentType !== prepared.source.contentType) return 'not-dispatched';

    const scope: ProbeScope = {
      product: 'studio',
      tenantId: job.tenantId,
      projectId: job.projectId,
      contractId: prepared.contractId,
      artifactId: prepared.source.artifactId,
      revisionId: prepared.source.revisionId,
      rightsDecisionId: prepared.source.rightsDecisionId,
      sourceSha256: prepared.source.sha256,
      operationKey: 'studio-probe-' + job.id,
      planSha256: prepared.planSha256,
    };
    let probeStarted = false;
    try {
      signal.throwIfAborted();
      if (!await config.currentLease(job.id, job.state.token)) return 'not-dispatched';
      await config.authorizeSource(prepared.source, scope, signal);
      let inspection: Inspection;
      if (prepared.source.byteLength > 24_000_000) {
        if (process.env.MKETY_STUDIO_LARGE_ANALYSIS_ENABLED !== 'true' ||
            prepared.source.contentType !== 'video/mp4') return 'not-dispatched';
        if (prepared.source.byteLength > STUDIO_MULTIPART_ANALYSIS_BYTES && !studioManagedAnalysisEnabled()) {
          return 'not-dispatched';
        }
        if (process.env.MKETY_STUDIO_SEEKABLE_PROBE_ENABLED === 'true') {
          if (!config.openSeekableSource) return 'not-dispatched';
          const source = await config.openSeekableSource({ artifact, contractId: scope.contractId, signal,
            async authorizeCurrentLeaseAndSource(stop) {
              if (!await config.currentLease(job.id, job.state.token)) throw new Error('CPU probe lease lost.');
              await config.authorizeSource(prepared.source, scope, stop);
            },
          });
          if (source.byteLength !== prepared.source.byteLength) return 'not-dispatched';
          probeStarted = true;
          inspection = await probeSeekableStudioVideo(source, config.ffprobe);
        } else {
          if (!config.openLargeSource) return 'not-dispatched';
          const stream = await config.openLargeSource(prepared.source, artifact, scope, signal);
          if (!await config.currentLease(job.id, job.state.token)) {
            await stream.cancel().catch(() => {});
            return 'not-dispatched';
          }
          probeStarted = true;
          inspection = await probeStudioVideoStream(stream, prepared.source, { ffprobe: config.ffprobe, signal });
        }
      } else {
        const bytes = await config.readSource(prepared.source, artifact, scope, signal);
        if (bytes.byteLength !== prepared.source.byteLength ||
          createHash('sha256').update(bytes).digest('hex') !== prepared.source.sha256) return 'not-dispatched';
        if (!await config.currentLease(job.id, job.state.token)) return 'not-dispatched';
        signal.throwIfAborted();
        probeStarted = true;
        inspection = await (config.probe ?? probeCpuMedia)(bytes, {
          ffprobe: config.ffprobe, contentType: prepared.source.contentType, signal,
        });
      }
      if (!await config.currentLease(job.id, job.state.token)) return 'unknown';
      await config.authorizeSource(prepared.source, scope, signal);
      if (!await config.currentLease(job.id, job.state.token)) return 'unknown';
      signal.throwIfAborted();
      await config.persist({ jobId: job.id, leaseToken: job.state.token, requestSha256: job.requestSha256, scope, source: prepared.source, inspection, signal });
      return 'completed';
    } catch {
      return signal.aborted ? 'unknown' : probeStarted ? 'failed' : 'not-dispatched';
    }
  };
  return handler;
}

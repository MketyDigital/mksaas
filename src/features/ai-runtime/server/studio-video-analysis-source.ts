import { z } from 'zod';

import { STUDIO_MULTIPART_ANALYSIS_BYTES, studioAnalysisSourceSchema, studioManagedAnalysisEnabled } from '@/shared/media/studio-analysis-limits';
import { type VideoIndexScope, videoIndexScopeSchema } from '@/shared/media/video-index-lifecycle';


const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const requestSchema = z.strictObject({ tenantId: id, projectId: id, contractId: id, artifactId: id });
const inspectionSchema = z.strictObject({
  durationMs: z.number().int().positive().max(1_800_000),
  preset: z.enum(['standard-video', 'standard-audio']),
  version: z.literal('cpu-probe-v1'),
});
const probeResultSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('pending') }),
  z.strictObject({ state: z.literal('failed') }),
  z.strictObject({
    state: z.literal('completed'),
    contractId: id,
    tenantId: id,
    projectId: id,
    planSha256: digest,
    source: studioAnalysisSourceSchema,
    inspection: inspectionSchema,
    completedAt: z.date(),
  }),
]);

type Request = z.infer<typeof requestSchema>;
type Source = z.infer<typeof studioAnalysisSourceSchema>;
export type StudioVideoAnalysisSourceResult = VideoIndexScope | { state: 'pending' | 'failed'; jobId?: string };

/** Compose server-approved artifact rights with the durable isolated FFprobe
 * result. No duration, preset, revision, digest, or rights decision comes from
 * the request. The caller supplies the authenticated contract authorizer and
 * idempotent probe admission boundary.
 */
export function createStudioVideoAnalysisSourceResolver(dependencies: {
  authorize(input: Request, signal: AbortSignal): Promise<void>;
  resolveApprovedSource(input: Request, signal: AbortSignal): Promise<unknown | null>;
  requireManagedSource?(input: Request, source: Source, signal: AbortSignal): Promise<void | 'pending' | 'failed'>;
  ensureCpuProbe(source: Source, signal: AbortSignal): Promise<{ jobId: string }>;
  readCpuProbeResult(jobId: string, input: Request, signal: AbortSignal): Promise<unknown>;
  version: string;
}) {
  if (!/^[a-zA-Z0-9._-]{1,80}$/.test(dependencies.version)) {
    throw new Error('Invalid video analysis source version.');
  }

  return async (raw: unknown, signal: AbortSignal): Promise<StudioVideoAnalysisSourceResult> => {
    const input = requestSchema.parse(raw);
    signal.throwIfAborted();
    await dependencies.authorize(input, signal);
    signal.throwIfAborted();

    const source = studioAnalysisSourceSchema.parse(await dependencies.resolveApprovedSource(input, signal));
    if (source.artifactId !== input.artifactId) throw new Error('Approved video source mismatch.');
    if (source.byteLength > STUDIO_MULTIPART_ANALYSIS_BYTES) {
      if (!studioManagedAnalysisEnabled() || !dependencies.requireManagedSource) {
        throw new Error('Managed Studio analysis unavailable.');
      }
      const state = await dependencies.requireManagedSource(input, source, signal);
      signal.throwIfAborted();
      if (state) return { state };
    }
    const probeJob = await dependencies.ensureCpuProbe(source, signal);
    if (!id.safeParse(probeJob.jobId).success) throw new Error('Invalid CPU probe job reference.');

    const probe = probeResultSchema.parse(await dependencies.readCpuProbeResult(probeJob.jobId, input, signal));
    await dependencies.authorize(input, signal);
    signal.throwIfAborted();
    const current = studioAnalysisSourceSchema.parse(await dependencies.resolveApprovedSource(input, signal));
    if (JSON.stringify(current) !== JSON.stringify(source)) throw new Error('Approved video source changed.');
    signal.throwIfAborted();
    if (probe.state !== 'completed') return { state: probe.state, jobId: probeJob.jobId };
    if (probe.contractId !== input.contractId || probe.tenantId !== input.tenantId ||
        probe.projectId !== input.projectId) {
      throw new Error('CPU probe result is outside the requested contract scope.');
    }
    if (JSON.stringify(probe.source) !== JSON.stringify(source)) {
      throw new Error('CPU probe result does not match the approved source.');
    }

    const expectedPreset = source.contentType === 'audio/wav' ? 'standard-audio' : 'standard-video';
    if (probe.inspection.preset !== expectedPreset) throw new Error('CPU probe preset mismatch.');

    return videoIndexScopeSchema.parse({
        product: 'studio',
        tenantId: input.tenantId,
        projectId: input.projectId,
        contractId: input.contractId,
        artifactId: input.artifactId,
        revisionId: source.revisionId,
        rightsDecisionId: source.rightsDecisionId,
        sourceSha256: source.sha256,
        sourceDurationMs: probe.inspection.durationMs,
        preset: probe.inspection.preset,
        version: dependencies.version,
      });
  };
}

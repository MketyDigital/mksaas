import { createHash } from 'node:crypto';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { createStudioArtifactRightsService } from '@/features/product-contracts/server/studio-artifact-rights';
import { createStudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';
import { productTerms } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { privateArtifactRevisions, productContracts, productEngagements } from '@/shared/db/schema';
import { planCpuProcessing } from '@/shared/media/cpu-processing';

import { readStudioCpuProbeResult } from './studio-cpu-probe-plan-store';
import { enqueueStudioCpuRender, loadStudioCpuRenderPlan, prepareStudioCpuRenderPlan, readStudioCpuRenderResult } from './studio-cpu-render-plan-store';

const id = z.uuid();
const scopeSchema = z.strictObject({ tenantId: id, projectId: id, contractId: id });
const reference = z.strictObject({ artifactId: id, probeJobId: id });
const requestSchema = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('trim'), source: reference, startMs: z.number().int().nonnegative(), endMs: z.number().int().positive() }),
  z.strictObject({ operation: z.literal('resize'), source: reference, resolution: z.enum(['720p', '1080p']) }),
  z.strictObject({ operation: z.literal('compress'), source: reference, quality: z.enum(['standard', 'compact']) }),
  z.strictObject({ operation: z.literal('thumbnail'), source: reference, atMs: z.number().int().nonnegative() }),
  z.strictObject({ operation: z.literal('mix'), source: reference, soundtrack: reference,
    originalVolume: z.number().min(0).max(1), soundtrackVolume: z.number().min(0).max(1) }),
  z.strictObject({ operation: z.literal('join'), sources: z.array(reference).min(2).max(8) }),
]);
const submitSchema = scopeSchema.extend({ request: requestSchema });
const statusSchema = scopeSchema.extend({ jobId: id });
type Scope = z.infer<typeof scopeSchema>;
type Reference = z.infer<typeof reference>;
type Source = { artifactId: string; revisionId: string; sha256: string; rightsDecisionId: string;
  durationMs: number; contentType: 'video/mp4' | 'audio/wav' };
type Prepared = Awaited<ReturnType<typeof prepareStudioCpuRenderPlan>>;

/** Customer may select a previously inspected artifact and an allowlisted
 * operation, but may not supply a duration, digest, grant or storage URL. */
export async function prepareStudioRenderCommand(raw: unknown,
  resolve: (scope: Scope, reference: Reference) => Promise<Source>) {
  const { request, ...scope } = submitSchema.parse(raw);
  async function video(ref: Reference) {
    const { contentType, ...source } = await resolve(scope, ref);
    if (source.artifactId !== ref.artifactId || contentType !== 'video/mp4') throw new Error('Studio render video unavailable.');
    return source;
  }
  async function soundtrack(ref: Reference) {
    const { contentType, ...source } = await resolve(scope, ref);
    if (source.artifactId !== ref.artifactId) throw new Error('Studio render soundtrack unavailable.');
    return contentType === 'audio/wav' ? { ...source, contentType } : source;
  }
  const resolved = request.operation === 'join'
    ? { ...request, sources: await Promise.all(request.sources.map(video)) }
    : request.operation === 'mix'
      ? { ...request, source: await video(request.source), soundtrack: await soundtrack(request.soundtrack) }
      : { ...request, source: await video(request.source) };
  return prepareStudioCpuRenderPlan({ ...scope, request: resolved });
}

/** Server composition. A trusted admission policy is required before creating
 * any work; the worker separately reserves durable commercial usage before CPU
 * execution. Reading status neither creates work nor grants artifact access. */
export function createStudioCpuRenderApi(config: {
  database: Database;
  request: NextRequest;
  admit?(plan: Prepared, signal: AbortSignal): Promise<void>;
}) {
  const { database } = config;
  const authorizeWork = createStudioWorkAuthorizer({ database, request: config.request });
  const rights = createStudioArtifactRightsService(database);
  async function authorize(input: Scope, artifactIds: readonly string[], signal: AbortSignal) {
    signal.throwIfAborted();
    const [row] = await database.select({ contract: productContracts, engagementId: productEngagements.id })
      .from(productContracts).innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
      .where(and(eq(productContracts.id, input.contractId), eq(productEngagements.tenantId, input.tenantId),
        eq(productEngagements.productKey, 'studio'))).limit(1);
    if (!row) throw new Error('Studio render agreement unavailable.');
    const scope = { product: 'studio' as const, tenantId: input.tenantId, projectId: input.projectId };
    await authorizeWork({ contract: { productKey: 'studio', tenantId: input.tenantId, engagementId: row.engagementId },
      contractId: input.contractId, scope, capability: 'video-render', rateVersion: productTerms.parse(row.contract.terms).rateVersion,
      artifactIds });
    signal.throwIfAborted();
    return { scope, termsSha256: row.contract.termsSha256 };
  }
  async function assertSources(plan: Prepared['plan'], signal: AbortSignal) {
    const sources = planCpuProcessing(plan.request).sources;
    const { scope, termsSha256 } = await authorize(plan, sources.map(source => source.artifactId), signal);
    for (const source of sources) {
      const grant = await rights.resolveUse({ scope, termsSha256, contractId: plan.contractId,
        artifactId: source.artifactId, capability: 'video-render' });
      if (!grant || grant.revisionId !== source.revisionId || grant.sha256 !== source.sha256 ||
          grant.rightsDecisionId !== source.rightsDecisionId ||
          grant.contentType !== ('contentType' in source ? source.contentType : 'video/mp4')) throw new Error('Studio render source changed.');
    }
    signal.throwIfAborted();
  }
  return {
    async submit(raw: unknown, signal: AbortSignal) {
      if (!config.admit) throw new Error('Studio render admission unavailable.');
      const prepared = await prepareStudioRenderCommand(raw, async (input, ref) => {
        const { scope, termsSha256 } = await authorize(input, [ref.artifactId], signal);
        const grant = await rights.resolveUse({ scope, termsSha256, contractId: input.contractId,
          artifactId: ref.artifactId, capability: 'video-render' });
        const probe = await readStudioCpuProbeResult(database, { ...input, jobId: ref.probeJobId });
        if (!grant || probe?.state !== 'completed' || probe.source.artifactId !== ref.artifactId ||
            probe.source.revisionId !== grant.revisionId || probe.source.sha256 !== grant.sha256 ||
            probe.source.rightsDecisionId !== grant.rightsDecisionId || probe.source.termsSha256 !== termsSha256 ||
            probe.source.contentType !== grant.contentType || probe.source.byteLength !== grant.byteLength ||
            (grant.contentType !== 'video/mp4' && grant.contentType !== 'audio/wav') ||
            probe.inspection.preset !== (grant.contentType === 'audio/wav' ? 'standard-audio' : 'standard-video')) {
          throw new Error('Studio render inspection unavailable.');
        }
        signal.throwIfAborted();
        return { artifactId: grant.artifactId, revisionId: grant.revisionId, sha256: grant.sha256,
          rightsDecisionId: grant.rightsDecisionId, contentType: grant.contentType, durationMs: probe.inspection.durationMs };
      });
      await assertSources(prepared.plan, signal);
      await config.admit(prepared, signal);
      signal.throwIfAborted();
      return enqueueStudioCpuRender(database, prepared.plan, plan => assertSources(plan, signal));
    },
    async status(raw: unknown, signal: AbortSignal) {
      const input = statusSchema.parse(raw);
      await authorize(input, [], signal);
      const plan = await loadStudioCpuRenderPlan(database, input.jobId, input.tenantId, input.projectId);
      if (!plan || plan.contractId !== input.contractId) throw new Error('Studio render job unavailable.');
      const scopedPlan = { contractId: input.contractId, tenantId: input.tenantId, projectId: input.projectId, request: plan.request };
      await assertSources(scopedPlan, signal);
      const result = await readStudioCpuRenderResult(database, input);
      if (!result) throw new Error('Studio render job unavailable.');
      if (result.state !== 'completed') {
        await assertSources(scopedPlan, signal);
        return { jobId: input.jobId, state: result.state };
      }
      // Bind the result to the ready, exact operation artifact. Do not return a
      // storage path, provider receipt, bearer URL or automatic download grant.
      const outputKey = 'studio-output:' + input.contractId + ':' + createHash('sha256')
        .update(JSON.stringify([input.tenantId, input.projectId, input.contractId, 'studio-render-' + input.jobId])).digest('hex');
      const [artifact] = await database.select({ id: privateArtifactRevisions.artifactId }).from(privateArtifactRevisions)
        .where(and(eq(privateArtifactRevisions.artifactId, result.result.artifactId),
          eq(privateArtifactRevisions.product, 'studio'), eq(privateArtifactRevisions.tenantId, input.tenantId),
          eq(privateArtifactRevisions.projectId, input.projectId), eq(privateArtifactRevisions.idempotencyKey, outputKey),
          eq(privateArtifactRevisions.sha256, result.result.sha256), eq(privateArtifactRevisions.contentType, result.result.contentType),
          isNotNull(privateArtifactRevisions.readyAt), isNull(privateArtifactRevisions.retiredAt))).limit(1);
      if (!artifact) throw new Error('Studio render output unavailable.');
      await assertSources(scopedPlan, signal);
      return { jobId: input.jobId, state: 'completed' as const, output: {
        artifactId: artifact.id, status: 'rights-review-required' as const,
        contentType: result.result.contentType, durationMs: result.result.durationMs,
      } };
    },
  };
}

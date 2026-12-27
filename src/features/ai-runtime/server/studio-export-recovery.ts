import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { calculateCapabilityCharge, normalizeCapabilityPrice, normalizeCapabilityReceipt } from '@/features/product-contracts/server/capability-accounting';
import { createProductContractService } from '@/features/product-contracts/server/service';
import { createStudioArtifactRightsService } from '@/features/product-contracts/server/studio-artifact-rights';
import { studioCpuRenderOutputIdentity } from '@/features/product-contracts/server/studio-cpu-render-provenance';
import { productTerms } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { privateArtifactRevisions, productContracts, productContractUsage, productEngagements, sharedJobs, studioCpuRenderPlans, studioMediaJobs, studioMediaPolicies } from '@/shared/db/schema';
import { verifyAzureStudioExport } from '@/shared/infrastructure/azure-studio-export';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';
import { planCpuProcessing } from '@/shared/media/cpu-processing';
import { requireStudioExportTransition, studioExportState } from '@/shared/media/studio-export-state';

import { loadStudioCpuRenderPlan } from './studio-cpu-render-plan-store';
import { studioMediaPolicySchema } from './studio-media-policies';

export const studioExportRecoveryTarget = z.strictObject({ tenantId: z.uuid(), projectId: z.uuid(), contractId: z.uuid(), jobId: z.uuid() });
const unavailable = () => new Error('Studio export recovery unavailable.');
type Reader = Pick<Database, 'select'>;

/** One operator-selected, read-only provider recovery. A positive version
 * readback is necessary but cannot replace missing commercial evidence. */
export async function recoverStudioExport(input: {
  database: Database; target: unknown; account: string; container: string;
  getReadToken(signal: AbortSignal): Promise<string>; signal: AbortSignal; fetcher?: typeof fetch;
}) {
  if (process.env.MKETY_STUDIO_EXPORT_RECOVERY_ENABLED !== 'true' ||
      process.env.MKETY_STUDIO_LARGE_EXPORT_ENABLED !== 'true') throw unavailable();
  const { database, signal } = input;
  const { tenantId, projectId, contractId, jobId } = studioExportRecoveryTarget.parse(input.target);
  const scope = { product: 'studio' as const, tenantId, projectId };
  const plan = await loadStudioCpuRenderPlan(database, jobId, tenantId, projectId);
  if (!plan || plan.contractId !== contractId) throw unavailable();
  const [stored] = await database.select().from(studioCpuRenderPlans).where(eq(studioCpuRenderPlans.jobId, jobId));
  const original = studioExportState.parse(stored?.exportState);
  if (original.phase === 'reserved' || original.planSha256 !== plan.planSha256) throw unavailable();
  const originalJson = JSON.stringify(original);
  const revision = { ...scope, artifactId: original.artifactId, revisionId: original.revisionId };
  const identity = studioCpuRenderOutputIdentity({ tenantId, projectId, contractId, jobId });
  const render = planCpuProcessing(plan.request);
  if (render.output !== 'output.mp4') throw unavailable();
  const rights = createStudioArtifactRightsService(database);
  async function authorize(reader: Reader, stop: AbortSignal) {
    stop.throwIfAborted();
    if (process.env.MKETY_STUDIO_EXPORT_RECOVERY_ENABLED !== 'true' || process.env.MKETY_STUDIO_LARGE_EXPORT_ENABLED !== 'true') throw unavailable();
    const [row] = await reader.select({ contract: productContracts, engagementId: productEngagements.id })
      .from(productContracts).innerJoin(productEngagements, eq(productContracts.engagementId, productEngagements.id))
      .where(and(eq(productContracts.id, contractId), eq(productEngagements.tenantId, tenantId), eq(productEngagements.productKey, 'studio')));
    const now = new Date();
    if (!row || row.contract.status !== 'active' || !row.contract.acceptedAt || !row.contract.provisionedAt ||
        row.contract.startsAt > now || row.contract.endsAt <= now) throw unavailable();
    const terms = productTerms.parse(row.contract.terms);
    if (!terms.studioProjectIds?.includes(projectId) || !terms.capabilities.includes('video-render')) throw unavailable();
    const [policy] = await reader.select().from(studioMediaPolicies).where(and(eq(studioMediaPolicies.id, original.policyId),
      eq(studioMediaPolicies.contractId, contractId), eq(studioMediaPolicies.projectId, projectId),
      eq(studioMediaPolicies.rateVersion, terms.rateVersion), eq(studioMediaPolicies.kind, 'cpu-render'), eq(studioMediaPolicies.enabled, true)));
    const configured = studioMediaPolicySchema.safeParse(policy?.policy);
    if (!configured.success || configured.data.kind !== 'cpu-render' || !configured.data.largeExport ||
        configured.data.largeExport.maxBytes !== original.maxBytes) throw unavailable();
    const [job] = await reader.select().from(sharedJobs).where(and(eq(sharedJobs.id, jobId),
      eq(sharedJobs.tenantId, tenantId), eq(sharedJobs.projectId, projectId), eq(sharedJobs.product, 'studio'),
      eq(sharedJobs.operation, 'studio-cpu-render-v1'), eq(sharedJobs.requestSha256, plan!.requestSha256)));
    const [control] = await reader.select({ cancelled: studioMediaJobs.cancelRequestedAt }).from(studioMediaJobs).where(eq(studioMediaJobs.jobId, jobId));
    const [current] = await reader.select().from(studioCpuRenderPlans).where(and(eq(studioCpuRenderPlans.jobId, jobId),
      eq(studioCpuRenderPlans.contractId, contractId), eq(studioCpuRenderPlans.planSha256, original.planSha256)));
    if (!job || job.state.status !== 'reconcile' || job.state.token !== original.leaseToken || control?.cancelled ||
        !current || JSON.stringify(studioExportState.parse(current.exportState)) !== originalJson) throw unavailable();
    for (const source of render.sources) {
      const grant = await rights.resolveUse({ scope, artifactId: source.artifactId, contractId,
        capability: 'video-render', termsSha256: row.contract.termsSha256 }, now, reader);
      if (!grant || grant.revisionId !== source.revisionId || grant.sha256 !== source.sha256 ||
          grant.rightsDecisionId !== source.rightsDecisionId || grant.contentType !== ('contentType' in source ? source.contentType : 'video/mp4')) throw unavailable();
    }
    const [artifact] = await reader.select().from(privateArtifactRevisions).where(and(eq(privateArtifactRevisions.artifactId, original.artifactId),
      eq(privateArtifactRevisions.revisionId, original.revisionId), eq(privateArtifactRevisions.tenantId, tenantId),
      eq(privateArtifactRevisions.projectId, projectId), eq(privateArtifactRevisions.product, 'studio'),
      eq(privateArtifactRevisions.idempotencyKey, identity.artifactKey)));
    if (!artifact || artifact.retiredAt || artifact.sha256 !== original.manifest.sha256 ||
        artifact.byteLength !== original.manifest.byteLength || artifact.storage !== 'azure-blob' || artifact.contentType !== 'video/mp4') throw unavailable();
    stop.throwIfAborted();
    return row.engagementId;
  }
  await authorize(database, signal);
  const proof = await verifyAzureStudioExport({ account: input.account, container: input.container,
    getReadToken: input.getReadToken, fetcher: input.fetcher }, { revision, attemptId: original.attemptId,
    manifest: original.manifest, ...('versionId' in original ? { versionId: original.versionId } : {}),
    authorize: async stop => { await authorize(database, stop); } }, signal);
  const verified = original.phase === 'staged' ? requireStudioExportTransition(original, { ...original, phase: 'verified', versionId: proof.versionId }) : original;
  const result = { artifactId: original.artifactId, status: 'rights-review-required', sha256: original.manifest.sha256,
    contentType: 'video/mp4', durationMs: render.expectedDurationMs, version: 'cpu-processing-v1', compute: 'cpu' };
  return database.transaction(async tx => {
    const [agreement] = await tx.select({ id: productContracts.id }).from(productContracts)
      .innerJoin(productEngagements, eq(productContracts.engagementId, productEngagements.id))
      .where(and(eq(productContracts.id, contractId), eq(productEngagements.tenantId, tenantId))).for('update');
    const [locked] = await tx.select({ id: sharedJobs.id }).from(sharedJobs).where(eq(sharedJobs.id, jobId)).for('update');
    if (!agreement || !locked) throw unavailable();
    const engagementId = await authorize(tx, signal);
    const [hold] = await tx.select().from(productContractUsage).where(and(eq(productContractUsage.contractId, contractId),
      eq(productContractUsage.requestKey, identity.requestKey))).for('update');
    if (!hold?.pricingSnapshot || hold.capability !== 'video-render' || !['held', 'settled'].includes(hold.status)) throw unavailable();
    if (!hold.providerReceipt) {
      // Preserve positive storage evidence, but never infer elapsed CPU usage.
      if (original.phase === 'staged') await tx.update(studioCpuRenderPlans).set({ exportState: verified }).where(eq(studioCpuRenderPlans.jobId, jobId));
      return { state: 'reconciliation-required' as const };
    }
    const { price } = normalizeCapabilityPrice(hold.pricingSnapshot);
    const receipt = normalizeCapabilityReceipt(hold.providerReceipt);
    if (price.routeId !== original.policyId || price.projectId !== projectId || price.provider !== 'studio-cpu' ||
        price.version !== 'cpu-processing-v1' || receipt.outputArtifact || receipt.videoReview) throw unavailable();
    const charge = calculateCapabilityCharge(price, receipt);
    if (charge.reserved !== hold.reservedMinor || charge.providerReserved !== hold.reservedProviderCostUsdMicros ||
        (hold.status === 'settled' && (charge.actual !== hold.actualMinor || charge.providerActual !== hold.actualProviderCostUsdMicros))) throw unavailable();
    await createProductContractService(tx).settleRecordedCapability({ tenantId, productKey: 'studio', engagementId }, contractId, identity.requestKey);
    await createPostgresArtifactIndex(tx).markReady({ revision, storage: 'azure-blob',
      sha256: original.manifest.sha256, byteLength: original.manifest.byteLength, contentType: 'video/mp4' }, signal);
    const published = verified.phase === 'published' ? verified : requireStudioExportTransition(verified, {
      ...original, phase: 'published', versionId: proof.versionId,
    });
    await tx.update(studioCpuRenderPlans).set({ exportState: published, result, completedAt: stored?.completedAt ?? nowForResult() })
      .where(eq(studioCpuRenderPlans.jobId, jobId));
    const done = await createPostgresJobDelivery(tx, { maxAttempts: 3, leaseMs: 600_000, retryDelayMs: 60_000 })
      .finalizeReconciledJob(scope, jobId, original.leaseToken, 'completed');
    if (!done) throw unavailable();
    signal.throwIfAborted();
    return { state: 'completed' as const };
  });
}

function nowForResult() { return new Date(); }

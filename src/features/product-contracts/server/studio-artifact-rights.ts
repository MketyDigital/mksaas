import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { loadStudioCpuRenderPlan, readStudioCpuRenderResult } from '@/features/ai-runtime/server/studio-cpu-render-plan-store';
import type { Database } from '@/shared/db';
import { privateArtifactRevisions, productContracts, productContractUsage, productEngagements, sharedJobs, studioArtifactRights, studioCpuRenderPlans } from '@/shared/db/schema';
import { jobInputsDigest, jobInputsSchema } from '@/shared/infrastructure/job-inputs';
import { derivedResultKey, type MediaDerivationProfile, planMediaDerivation } from '@/shared/infrastructure/media-derivation-reuse';
import type { ArtifactScope } from '@/shared/infrastructure/private-artifacts';
import { planCpuProcessing } from '@/shared/media/cpu-processing';

import { calculateCapabilityCharge, normalizeCapabilityPrice, normalizeCapabilityReceipt } from './capability-accounting';
import type { ContractScope } from './service';
import { isStudioGeneratedCapability, STUDIO_GENERATED_OUTPUT_PREFIX, studioGeneratedRequestKey } from './studio-capability-keys';
import { studioCpuRenderOutputIdentity } from './studio-cpu-render-provenance';
import { studioUploadPrefix } from './studio-upload-admission';
import { productTerms } from './terms';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const capabilities = z.array(z.string().regex(/^[a-z][a-z0-9-]{0,39}$/)).min(1).max(32);
const target = z.strictObject({
  contractId: z.uuid(), artifactId: z.uuid(), projectId: z.uuid(),
});
const approval = target.extend({
  revisionId: z.uuid(), sha256: digest, capabilities,
  derivedReusePolicySha256: digest.optional(),
  rightsUntil: z.iso.datetime(), retainUntil: z.iso.datetime(),
  evidenceRef: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/),
});

function artifactScope(scope: ArtifactScope, artifactId: string) {
  return and(eq(privateArtifactRevisions.artifactId, artifactId),
    eq(privateArtifactRevisions.tenantId, scope.tenantId), eq(privateArtifactRevisions.projectId, scope.projectId),
    eq(privateArtifactRevisions.product, 'studio'), isNotNull(privateArtifactRevisions.readyAt), isNull(privateArtifactRevisions.retiredAt));
}

type RightsUse = { scope: ArtifactScope; artifactId: string; contractId: string; capability: string; termsSha256: string };
export type StudioDerivedReuse = { sourceId: string; jobId: string; profile: MediaDerivationProfile };

function validGrant(artifact: typeof privateArtifactRevisions.$inferSelect, grant: typeof studioArtifactRights.$inferSelect,
  input: RightsUse, now: Date) {
  const allowed = capabilities.safeParse(grant.capabilities);
  return (artifact.byteLength <= 24_000_000 || input.capability === 'media-delivery' ||
    (process.env.MKETY_STUDIO_LARGE_ANALYSIS_ENABLED === 'true' && input.capability === 'video-analysis' && artifact.contentType === 'video/mp4')) && allowed.success && allowed.data.includes(input.capability) && grant.revisionId === artifact.revisionId &&
    grant.sha256 === artifact.sha256 && grant.termsSha256 === input.termsSha256 && !grant.revokedAt &&
    grant.approvedAt <= now && grant.rightsUntil > now && grant.retainUntil > now;
}

/** Trusted server-only service. Approval/revocation callers must authenticate Ops.
 * Evidence references identify reviewed records, not proof supplied by a customer.
 */
export function createStudioArtifactRightsService(database: Database) {
  return {
    async approve(contract: ContractScope, actor: string, raw: unknown, now = new Date()) {
      const input = approval.parse(raw);
      if (contract.productKey !== 'studio' || !actor) throw new Error('Studio artifact approval unavailable.');
      return database.transaction(async (tx) => {
        const [row] = await tx.select({ contract: productContracts }).from(productContracts)
          .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
          .where(and(eq(productContracts.id, input.contractId), eq(productEngagements.id, contract.engagementId),
            eq(productEngagements.tenantId, contract.tenantId), eq(productEngagements.productKey, 'studio'))).for('update');
        if (!row || row.contract.status !== 'active' || !row.contract.acceptedAt || !row.contract.provisionedAt ||
          row.contract.startsAt > now || row.contract.endsAt <= now) throw new Error('Studio artifact agreement unavailable.');
        const terms = productTerms.parse(row.contract.terms);
        const rightsUntil = new Date(input.rightsUntil);
        const retainUntil = new Date(input.retainUntil);
        if (!terms.studioProjectIds?.includes(input.projectId) ||
          input.capabilities.some((capability) => !terms.capabilities.includes(capability)) ||
          rightsUntil <= now || rightsUntil > row.contract.endsAt || retainUntil <= now) {
          throw new Error('Studio artifact approval exceeds agreement or retention.');
        }
        const scope = { product: 'studio' as const, tenantId: contract.tenantId, projectId: input.projectId };
        const [artifact] = await tx.select().from(privateArtifactRevisions)
          .where(artifactScope(scope, input.artifactId)).for('update');
        if (!artifact || artifact.revisionId !== input.revisionId || artifact.sha256 !== input.sha256) {
          throw new Error('Studio artifact revision unavailable.');
        }
        if (artifact.byteLength > 24_000_000 && input.capabilities.some(capability =>
          capability !== 'media-delivery' && !(process.env.MKETY_STUDIO_LARGE_ANALYSIS_ENABLED === 'true' &&
            capability === 'video-analysis' && artifact.contentType === 'video/mp4'))) {
          throw new Error('Large media capability unavailable.');
        }
        if (artifact.idempotencyKey.startsWith('client-upload:studio-') && !artifact.idempotencyKey.startsWith(studioUploadPrefix(row.contract.id))) {
          throw new Error('Uploaded artifact agreement unavailable.');
        }
        // Generation does not itself confer rights. New generated artifacts
        // require a matching settled output receipt before any Ops grant.
        if (artifact.idempotencyKey.startsWith(STUDIO_GENERATED_OUTPUT_PREFIX)) {
          const requestKey = studioGeneratedRequestKey(row.contract.id, artifact.idempotencyKey);
          if (!requestKey) throw new Error('Generated artifact agreement unavailable.');
          const [usage] = await tx.select().from(productContractUsage).where(and(
            eq(productContractUsage.contractId, row.contract.id), eq(productContractUsage.requestKey, requestKey),
            eq(productContractUsage.status, 'settled'),
          ));
          if (!usage || !usage.pricingSnapshot || !usage.providerReceipt) {
            throw new Error('Generated artifact settlement unavailable.');
          }
          const { price } = normalizeCapabilityPrice(usage.pricingSnapshot);
          const receipt = normalizeCapabilityReceipt(usage.providerReceipt);
          const output = receipt.outputArtifact;
          const measured = calculateCapabilityCharge(price, receipt);
          if (price.projectId !== scope.projectId || price.rateVersion !== terms.rateVersion ||
            measured.reserved !== usage.reservedMinor || measured.actual !== usage.actualMinor ||
            measured.providerReserved === null || measured.providerReserved !== usage.reservedProviderCostUsdMicros ||
            measured.providerActual !== usage.actualProviderCostUsdMicros) {
            throw new Error('Generated artifact settlement evidence mismatch.');
          }
          if (usage.capability === 'video-render') {
            if (price.provider !== 'studio-cpu' || price.version !== 'cpu-processing-v1' || output || receipt.videoReview) {
              throw new Error('Render settlement evidence mismatch.');
            }
            const [render] = await tx.select({ job: sharedJobs }).from(studioCpuRenderPlans)
              .innerJoin(sharedJobs, eq(sharedJobs.id, studioCpuRenderPlans.jobId))
              .where(and(eq(studioCpuRenderPlans.contractId, row.contract.id),
                eq(sharedJobs.tenantId, contract.tenantId), eq(sharedJobs.projectId, input.projectId),
                eq(sharedJobs.product, 'studio'), eq(sharedJobs.operation, 'studio-cpu-render-v1'),
                sql`${studioCpuRenderPlans.result}->>'artifactId' = ${artifact.artifactId}`)).limit(1);
            if (!render || render.job.state.status !== 'completed') throw new Error('Render provenance unavailable.');
            const identity = studioCpuRenderOutputIdentity({ tenantId: contract.tenantId, projectId: input.projectId,
              contractId: row.contract.id, jobId: render.job.id });
            if (requestKey !== identity.requestKey || artifact.idempotencyKey !== identity.artifactKey) {
              throw new Error('Render identity mismatch.');
            }
            const query = { jobId: render.job.id, tenantId: contract.tenantId, projectId: input.projectId, contractId: row.contract.id };
            const plan = await loadStudioCpuRenderPlan(tx, query.jobId, query.tenantId, query.projectId);
            const result = await readStudioCpuRenderResult(tx, query);
            if (!plan || plan.contractId !== row.contract.id || result?.state !== 'completed' ||
              result.result.artifactId !== artifact.artifactId || result.result.sha256 !== artifact.sha256 ||
              result.result.contentType !== artifact.contentType) throw new Error('Render output mismatch.');
            for (const source of planCpuProcessing(plan.request).sources) {
              const [sourceRow] = await tx.select({ artifact: privateArtifactRevisions, grant: studioArtifactRights })
                .from(studioArtifactRights)
                .innerJoin(privateArtifactRevisions, eq(privateArtifactRevisions.artifactId, studioArtifactRights.artifactId))
                .where(and(artifactScope(scope, source.artifactId), eq(studioArtifactRights.contractId, row.contract.id))).limit(1).for('update');
              if (!sourceRow || !validGrant(sourceRow.artifact, sourceRow.grant, {
                scope, artifactId: source.artifactId, contractId: row.contract.id,
                capability: 'video-render', termsSha256: row.contract.termsSha256,
              }, now) || sourceRow.artifact.revisionId !== source.revisionId || sourceRow.artifact.sha256 !== source.sha256 ||
                sourceRow.grant.id !== source.rightsDecisionId) throw new Error('Render source rights changed.');
            }
          } else if (!isStudioGeneratedCapability(usage.capability) || !output ||
            output.artifactId !== artifact.artifactId || output.revisionId !== artifact.revisionId ||
            output.sha256 !== artifact.sha256 || output.byteLength !== artifact.byteLength ||
            output.contentType !== artifact.contentType ||
            (usage.capability === 'image' ? output.contentType !== 'image/png' : usage.capability === 'video-generation' ? output.contentType !== 'video/mp4' : !['audio/wav', 'audio/mpeg'].includes(output.contentType))) {
            throw new Error('Generated artifact settlement evidence mismatch.');
          }
        }
        const [grant] = await tx.insert(studioArtifactRights).values({
          artifactId: artifact.artifactId, contractId: row.contract.id, revisionId: artifact.revisionId,
          sha256: artifact.sha256, termsSha256: row.contract.termsSha256,
          capabilities: [...new Set(input.capabilities)].sort(), rightsUntil, retainUntil,
          derivedReusePolicySha256: input.derivedReusePolicySha256 ?? null,
          evidenceRef: input.evidenceRef, approvedBy: actor, approvedAt: now,
        }).onConflictDoNothing({ target: [studioArtifactRights.artifactId, studioArtifactRights.contractId] })
          .returning({ id: studioArtifactRights.id });
        if (!grant) throw new Error('Studio artifact grant already exists; review separately.');
      });
    },
    async revoke(contract: ContractScope, actor: string, raw: unknown, now = new Date()) {
      const input = target.parse(raw);
      if (contract.productKey !== 'studio' || !actor) throw new Error('Studio artifact revocation unavailable.');
      return database.transaction(async (tx) => {
        const [row] = await tx.select({ id: studioArtifactRights.id }).from(studioArtifactRights)
          .innerJoin(privateArtifactRevisions, eq(privateArtifactRevisions.artifactId, studioArtifactRights.artifactId))
          .innerJoin(productContracts, eq(productContracts.id, studioArtifactRights.contractId))
          .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
          .where(and(eq(studioArtifactRights.contractId, input.contractId), eq(productEngagements.id, contract.engagementId),
            eq(productEngagements.tenantId, contract.tenantId), eq(productEngagements.productKey, 'studio'),
            eq(privateArtifactRevisions.artifactId, input.artifactId), eq(privateArtifactRevisions.product, 'studio'),
            eq(privateArtifactRevisions.tenantId, contract.tenantId), eq(privateArtifactRevisions.projectId, input.projectId)))
          .for('update');
        if (!row) throw new Error('Studio artifact grant unavailable.');
        await tx.update(studioArtifactRights).set({ revokedBy: actor, revokedAt: now })
          .where(and(eq(studioArtifactRights.id, row.id), isNull(studioArtifactRights.revokedAt)));
      });
    },
    /** Called after session/seat/project authorization. Never return grant metadata to clients. */
    /** Resolve a current, ready, rights-approved immutable source for server jobs.
     * The returned decision ID and revision metadata are server records, never
     * customer-supplied authority.
     */
    async resolveUse(input: RightsUse, now = new Date(), reader: Pick<Database, 'select'> = database) {
      if (input.scope.product !== 'studio' || !z.uuid().safeParse(input.artifactId).success ||
        !z.uuid().safeParse(input.contractId).success || !digest.safeParse(input.termsSha256).success) return null;
              const [row] = await reader.select({ artifact: privateArtifactRevisions, grant: studioArtifactRights })
        .from(studioArtifactRights)
        .innerJoin(privateArtifactRevisions, eq(privateArtifactRevisions.artifactId, studioArtifactRights.artifactId))
        .where(and(artifactScope(input.scope, input.artifactId), eq(studioArtifactRights.contractId, input.contractId),
          isNull(studioArtifactRights.revokedAt))).limit(1);
      if (!row?.grant || !row.artifact || !validGrant(row.artifact, row.grant, input, now)) return null;
      return {
        rightsDecisionId: row.grant.id,
        artifactId: row.artifact.artifactId,
        revisionId: row.artifact.revisionId,
        sha256: row.artifact.sha256,
        contentType: row.artifact.contentType,
        byteLength: row.artifact.byteLength,
      };
    },
    async canUse(input: RightsUse, now = new Date()) {
      if (input.scope.product !== 'studio' || !z.uuid().safeParse(input.artifactId).success ||
        !z.uuid().safeParse(input.contractId).success || !digest.safeParse(input.termsSha256).success) return false;
      const [row] = await database.select({ artifact: privateArtifactRevisions, grant: studioArtifactRights })
        .from(studioArtifactRights)
        .innerJoin(privateArtifactRevisions, eq(privateArtifactRevisions.artifactId, studioArtifactRights.artifactId))
        .where(and(artifactScope(input.scope, input.artifactId), eq(studioArtifactRights.contractId, input.contractId),
          isNull(studioArtifactRights.revokedAt))).limit(1);
      if (!row?.grant || !row.artifact) return false;
      const { artifact, grant } = row;
      return validGrant(artifact, grant, input, now);
    },
    /** Only a verified one-hop completed derivation may inherit a source's
     * explicitly approved reuse policy. No automatic grant row or new rights.
     * Direct result grants, including revoked ones, take precedence.
     */
    async canReuseDerived(input: RightsUse, lineage: StudioDerivedReuse, now = new Date()) {
      if (input.scope.product !== 'studio' || !z.uuid().safeParse(input.artifactId).success ||
        !z.uuid().safeParse(input.contractId).success || !z.uuid().safeParse(lineage.sourceId).success ||
        !z.uuid().safeParse(lineage.jobId).success || !digest.safeParse(input.termsSha256).success ||
        input.artifactId === lineage.sourceId) return false;
      const [source] = await database.select({ artifact: privateArtifactRevisions, grant: studioArtifactRights })
        .from(studioArtifactRights)
        .innerJoin(privateArtifactRevisions, eq(privateArtifactRevisions.artifactId, studioArtifactRights.artifactId))
        .where(and(artifactScope(input.scope, lineage.sourceId), eq(studioArtifactRights.contractId, input.contractId))).limit(1);
      if (!source || !validGrant(source.artifact, source.grant, input, now)) return false;
      const [result] = await database.select().from(privateArtifactRevisions)
        .where(artifactScope(input.scope, input.artifactId)).limit(1);
      if (!result || result.idempotencyKey !== derivedResultKey(lineage.jobId) || result.contentType !== 'application/json') return false;
      const [job] = await database.select().from(sharedJobs).where(and(eq(sharedJobs.id, lineage.jobId),
        eq(sharedJobs.tenantId, input.scope.tenantId), eq(sharedJobs.projectId, input.scope.projectId),
        eq(sharedJobs.product, 'studio'))).limit(1);
      if (!job || job.state.status !== 'completed') return false;
      const manifest = jobInputsSchema.safeParse(job.inputs);
      if (!manifest.success || manifest.data.artifacts.length !== 1) return false;
      const plan = await planMediaDerivation(input.scope, {
        revision: { ...input.scope, artifactId: source.artifact.artifactId, revisionId: source.artifact.revisionId },
        storage: source.artifact.storage, sha256: source.artifact.sha256,
        byteLength: source.artifact.byteLength, contentType: source.artifact.contentType,
      }, lineage.profile);
      if (job.operation !== plan.admission.operation || job.idempotencyKey !== plan.admission.idempotencyKey ||
        job.requestSha256 !== plan.admission.requestSha256 ||
        await jobInputsDigest(manifest.data) !== plan.admission.requestSha256) return false;
      const [direct] = await database.select().from(studioArtifactRights).where(and(
        eq(studioArtifactRights.artifactId, input.artifactId), eq(studioArtifactRights.contractId, input.contractId))).limit(1);
      if (direct) return validGrant(result, direct, input, now);
      const capability = lineage.profile.operation === 'media-transcribe-v1' ? 'transcription' : 'video-analysis';
      return input.capability === capability && source.grant.derivedReusePolicySha256 === lineage.profile.reusePolicySha256;
    },
  };
}

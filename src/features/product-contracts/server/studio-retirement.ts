import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { privateArtifactRevisions, productContractUsage, sharedJobs, studioArtifactRights } from '@/shared/db/schema';
import type { PrivateArtifact } from '@/shared/infrastructure/private-artifacts';

import { calculateCapabilityCharge, normalizeCapabilityPrice, normalizeCapabilityReceipt } from './capability-accounting';
import { isStudioGeneratedCapability, studioGeneratedRequestKey } from './studio-capability-keys';

const target = z.strictObject({
  tenantId: z.uuid(), projectId: z.uuid(), artifactId: z.uuid(), revisionId: z.uuid(), contractId: z.uuid(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const review = target.extend({
  account: z.string().regex(/^[a-z0-9]{3,24}$/),
  container: z.string().regex(/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,61}[a-z0-9]$/),
  evidenceRef: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/),
  legalAndDependencyReviewComplete: z.literal(true),
});
const recordedReview = review.extend({ actor: z.string().min(1).max(200) });
type Target = z.infer<typeof target>;
type Reviewed = z.infer<typeof recordedReview>;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

function where(input: Target) {
  return and(eq(privateArtifactRevisions.product, 'studio'), eq(privateArtifactRevisions.tenantId, input.tenantId),
    eq(privateArtifactRevisions.projectId, input.projectId), eq(privateArtifactRevisions.artifactId, input.artifactId),
    eq(privateArtifactRevisions.revisionId, input.revisionId), eq(privateArtifactRevisions.sha256, input.sha256));
}

async function checkReview(tx: Tx, input: Target, now: Date) {
  const [artifact] = await tx.select().from(privateArtifactRevisions).where(where(input)).for('update');
  const key = artifact && studioGeneratedRequestKey(input.contractId, artifact.idempotencyKey);
  if (!artifact || !key || artifact.storage !== 'azure-blob') throw new Error('Only exact Studio generated Blob revisions may be reviewed.');
  const [settled] = await tx.select().from(productContractUsage)
    .where(and(eq(productContractUsage.contractId, input.contractId), eq(productContractUsage.requestKey, key),
      eq(productContractUsage.status, 'settled'))).limit(1);
  if (!settled?.pricingSnapshot || !settled.providerReceipt || !isStudioGeneratedCapability(settled.capability)) {
    throw new Error('Studio generated settlement unavailable.');
  }
  const { price } = normalizeCapabilityPrice(settled.pricingSnapshot);
  const receipt = normalizeCapabilityReceipt(settled.providerReceipt);
  const measured = calculateCapabilityCharge(price, receipt);
  const output = receipt.outputArtifact;
  if (price.projectId !== input.projectId || measured.actual !== settled.actualMinor ||
    measured.reserved !== settled.reservedMinor || measured.providerReserved !== settled.reservedProviderCostUsdMicros ||
    measured.providerActual !== settled.actualProviderCostUsdMicros || !output ||
    output.artifactId !== artifact.artifactId || output.revisionId !== artifact.revisionId ||
    output.sha256 !== artifact.sha256 || output.byteLength !== artifact.byteLength || output.contentType !== artifact.contentType) {
    throw new Error('Studio retirement settlement evidence mismatch.');
  }
  const grants = await tx.select().from(studioArtifactRights).where(eq(studioArtifactRights.artifactId, input.artifactId));
  if (!grants.length || !grants.some((grant) => grant.contractId === input.contractId) ||
    grants.some((grant) => grant.retainUntil > now || grant.rightsUntil > now || grant.derivedReusePolicySha256 !== null ||
      grant.revisionId !== input.revisionId || grant.sha256 !== input.sha256)) {
    throw new Error('Studio retention, rights or lineage review is incomplete.');
  }
  const [dependency] = await tx.select({ id: sharedJobs.id }).from(sharedJobs)
    .where(sql`${sharedJobs.inputs} @> ${JSON.stringify({ artifacts: [{ artifactId: input.artifactId }] })}::jsonb`).limit(1);
  if (dependency) throw new Error('Studio artifact has recorded job dependencies.');
  return artifact;
}

/** Only trusted Ops callers with explicit reviewed legal evidence.
 * Retire first, preserve the immutable index and all historical billing/grants.
 * No automatic or customer-accessible deletion and no original/derived assets.
 */
export function createStudioRetirementService(database: Database) {
  return {
    async retire(raw: unknown, actor: string, now = new Date()) {
      const input = recordedReview.parse({ ...review.parse(raw), actor });
      return database.transaction(async (tx) => {
        const artifact = await checkReview(tx, input, now);
        if (!artifact.readyAt || artifact.retiredAt) throw new Error('Studio artifact is not available for retirement.');
        await tx.update(privateArtifactRevisions).set({ retiredAt: now, readyAt: null, retirementReview: input }).where(where(input));
      });
    },
    /** A separately authorized worker supplies a location-bound conditional
     * delete implementation and explicit second operator approval. A provider
     * acceptance is not proof of permanent deletion under soft-delete/backups.
     */
    async acceptStorageDeletion(raw: unknown, actor: string, deleteExact: (artifact: PrivateArtifact, review: Reviewed) => Promise<void>, now = new Date()) {
      const input = target.parse(raw);
      if (!actor || process.env.MKETY_STUDIO_RETENTION_PURGE_ENABLED !== 'true') throw new Error('Studio storage deletion disabled.');
      return database.transaction(async (tx) => {
        const artifact = await checkReview(tx, input, now);
        const approved = recordedReview.parse(artifact.retirementReview);
        if (!artifact.retiredAt || artifact.readyAt || artifact.storageDeleteAcceptedAt ||
          now.getTime() - artifact.retiredAt.getTime() < 900_000 || approved.actor === actor ||
          Object.entries(input).some(([key, value]) => approved[key as keyof Target] !== value)) {
          throw new Error('Studio deletion review or grace period unavailable.');
        }
        await deleteExact({ revision: { product: 'studio', tenantId: input.tenantId, projectId: input.projectId,
          artifactId: input.artifactId, revisionId: input.revisionId }, storage: artifact.storage,
          sha256: artifact.sha256, byteLength: artifact.byteLength, contentType: artifact.contentType }, approved);
        await tx.update(privateArtifactRevisions).set({ storageDeleteAcceptedAt: now,
          retirementReview: { ...approved, deletionActor: actor } }).where(where(input));
      });
    },
  };
}

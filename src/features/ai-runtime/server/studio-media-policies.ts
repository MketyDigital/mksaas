import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { calculateCapabilityCharge, normalizeCapabilityPrice, normalizeCapabilityReceipt } from '@/features/product-contracts/server/capability-accounting';
import { productTerms } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { productContracts, productContractUsage, productEngagements, projects, studioMediaMeterEvidence, studioMediaPolicies, videoIndexCache } from '@/shared/db/schema';
import type { VideoIndexScope } from '@/shared/media/video-index-lifecycle';
import { indexCacheKey } from '@/shared/media/video-index-lifecycle';

import { studioIndexerConfigSchema } from './studio-video-indexer-runtime';

const id = z.uuid();
const ref = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/);
const version = z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/);
const rate = z.string().regex(/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,12})?$/).refine(value => /[1-9]/.test(value));
const prices = { minorPerUnit: rate, providerUsdMicrosPerUnit: rate };
export const studioMediaPolicySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('cpu-render'), maxSeconds: z.number().int().min(1).max(600),
    largeExport: z.strictObject({ maxBytes: z.number().int().min(1).max(5_000_000_000),
      capacityBytes: z.string().regex(/^[1-9][0-9]{0,12}$/) }).refine(v => BigInt(v.capacityBytes) >= BigInt(v.maxBytes) && BigInt(v.capacityBytes) <= 1_000_000_000_000n).optional(), ...prices }),
  z.strictObject({ kind: z.literal('video-index'), maxSourceMs: z.number().int().min(1000).max(1_800_000),
    indexer: studioIndexerConfigSchema,
    aliasCapacityBytes: z.string().regex(/^[1-9][0-9]{0,12}$/).refine(value => BigInt(value) <= 1_000_000_000_000n).optional(), ...prices }),
]);
const approvalSchema = z.strictObject({ contractId: id, projectId: id, rateVersion: version, evidenceRef: ref, policy: studioMediaPolicySchema });
const evidenceSchema = z.strictObject({ contractId: id, indexKey: z.string().regex(/^[a-f0-9]{64}$/),
  providerId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/), quantity: z.string().regex(/^[1-9][0-9]{0,6}$/), evidenceRef: ref });
type Kind = z.infer<typeof studioMediaPolicySchema>['kind'];

/** Ops-reviewed policies have no defaults. Provider cost rates describe the
 * approved allocation model and require independent supplier reconciliation. */
export function createStudioMediaPolicies(database: Database) {
  async function select(input: { contractId: string; projectId: string; rateVersion: string; kind: Kind }) {
    const rows = await database.select().from(studioMediaPolicies).where(and(
      eq(studioMediaPolicies.contractId, input.contractId), eq(studioMediaPolicies.projectId, input.projectId),
      eq(studioMediaPolicies.rateVersion, input.rateVersion), eq(studioMediaPolicies.kind, input.kind),
      eq(studioMediaPolicies.enabled, true))).limit(2);
    if (rows.length !== 1) return null;
    const row = rows[0]!;
    const policy = studioMediaPolicySchema.parse(row.policy);
    if (policy.kind !== input.kind) return null;
    return { row, policy };
  }
  return {
    select,
    async approve(raw: unknown, actor: string) {
      const input = approvalSchema.parse(raw);
      if (!ref.safeParse(actor).success) throw new Error('Media policy review unavailable.');
      return database.transaction(async tx => {
        const [agreement] = await tx.select({ contract: productContracts }).from(productContracts)
          .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
          .innerJoin(projects, and(eq(projects.id, input.projectId), eq(projects.tenantId, productEngagements.tenantId)))
          .where(and(eq(productContracts.id, input.contractId), eq(productEngagements.productKey, 'studio'))).for('update');
        const now = new Date();
        if (!agreement || agreement.contract.status !== 'active' || !agreement.contract.acceptedAt ||
          !agreement.contract.provisionedAt || agreement.contract.startsAt > now || agreement.contract.endsAt <= now) {
          throw new Error('Media agreement unavailable.');
        }
        const terms = productTerms.parse(agreement.contract.terms);
        const capability = input.policy.kind === 'cpu-render' ? 'video-render' : 'video-analysis';
        if (terms.rateVersion !== input.rateVersion || !terms.studioProjectIds?.includes(input.projectId) ||
          !terms.capabilities.includes(capability)) throw new Error('Media tariff outside agreement.');
        const [row] = await tx.insert(studioMediaPolicies).values({ contractId: input.contractId, projectId: input.projectId,
          kind: input.policy.kind, rateVersion: input.rateVersion, policy: input.policy, evidenceRef: input.evidenceRef,
          approvedBy: actor, enabled: false }).returning({ id: studioMediaPolicies.id });
        return row;
      });
    },
    async setEnabled(policyId: string, enabled: boolean, actor: string) {
      id.parse(policyId); z.boolean().parse(enabled); ref.parse(actor);
      return database.transaction(async tx => {
        const [row] = await tx.select().from(studioMediaPolicies).where(eq(studioMediaPolicies.id, policyId)).for('update');
        if (!row) throw new Error('Media policy unavailable.');
        const [contract] = await tx.select().from(productContracts).where(eq(productContracts.id, row.contractId)).for('update');
        if (!contract) throw new Error('Media agreement unavailable.');
        if (enabled) {
          const terms = productTerms.parse(contract.terms);
          const policy = studioMediaPolicySchema.parse(row.policy);
          if (contract.status !== 'active' || terms.rateVersion !== row.rateVersion ||
            !terms.studioProjectIds?.includes(row.projectId) || policy.kind !== row.kind) throw new Error('Media policy changed.');
          const others = await tx.select({ id: studioMediaPolicies.id }).from(studioMediaPolicies).where(and(
            eq(studioMediaPolicies.contractId, row.contractId), eq(studioMediaPolicies.projectId, row.projectId),
            eq(studioMediaPolicies.rateVersion, row.rateVersion), eq(studioMediaPolicies.kind, row.kind),
            eq(studioMediaPolicies.enabled, true))).limit(2);
          if (others.some(other => other.id !== row.id)) throw new Error('Disable the previous media policy first.');
        }
        await tx.update(studioMediaPolicies).set({ enabled, changedAt: new Date() }).where(eq(studioMediaPolicies.id, row.id));
      });
    },
    /** Record only independently reviewed provider evidence. A terminal state
     * alone cannot establish billable usage. No customer endpoint calls this. */
    async recordIndexEvidence(raw: unknown, actor: string) {
      const input = evidenceSchema.parse(raw); ref.parse(actor);
      return database.transaction(async tx => {
        const requestKey = 'video-index:' + input.indexKey;
        const [hold] = await tx.select().from(productContractUsage).where(and(
          eq(productContractUsage.contractId, input.contractId), eq(productContractUsage.requestKey, requestKey),
          eq(productContractUsage.capability, 'video-analysis'))).for('update');
        const [index] = await tx.select().from(videoIndexCache).where(eq(videoIndexCache.key, input.indexKey)).limit(1);
        if (!hold?.pricingSnapshot || !index || await indexCacheKey(index.scope) !== input.indexKey || index.scope.product !== 'studio' || index.scope.contractId !== input.contractId ||
          index.state.providerId !== input.providerId || !['pending', 'completed', 'failed'].includes(index.state.state)) {
          throw new Error('Index evidence identity unavailable.');
        }
        const pricing = normalizeCapabilityPrice(hold.pricingSnapshot);
        if (pricing.price.projectId !== index.projectId || pricing.price.provider !== 'azure-video-indexer') throw new Error('Index tariff mismatch.');
        const receipt = normalizeCapabilityReceipt({ routeId: pricing.price.routeId, provider: pricing.price.provider,
          deployment: pricing.price.deployment, version: pricing.price.version, providerRequestId: input.providerId,
          usage: { status: 'reported', units: [{ meter: 'index-seconds', quantity: input.quantity }] } });
        calculateCapabilityCharge(pricing.price, receipt);
        const existing = await tx.select().from(studioMediaMeterEvidence).where(and(eq(studioMediaMeterEvidence.contractId, input.contractId),
          eq(studioMediaMeterEvidence.requestKey, requestKey))).limit(1);
        if (existing.length) throw new Error('Index evidence already reviewed.');
        await tx.insert(studioMediaMeterEvidence).values({ contractId: input.contractId, requestKey,
          receipt, evidenceRef: input.evidenceRef, reviewedBy: actor });
      });
    },
    async indexEvidence(scope: VideoIndexScope, providerId: string) {
      const requestKey = 'video-index:' + await indexCacheKey(scope);
      const rows = await database.select().from(studioMediaMeterEvidence).where(and(
        eq(studioMediaMeterEvidence.contractId, scope.contractId), eq(studioMediaMeterEvidence.requestKey, requestKey))).limit(2);
      if (rows.length !== 1) return null;
      const receipt = normalizeCapabilityReceipt(rows[0]!.receipt);
      return receipt.providerRequestId === providerId ? receipt : null;
    },
  };
}

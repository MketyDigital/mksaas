import { and, eq, gt, sql } from 'drizzle-orm';

import { calculateCapabilityCharge, normalizeCapabilityPrice, normalizeCapabilityReceipt } from '@/features/product-contracts/server/capability-accounting';
import { createProductContractService } from '@/features/product-contracts/server/service';
import { createStudioArtifactRightsService } from '@/features/product-contracts/server/studio-artifact-rights';
import { studioCpuRenderOutputIdentity } from '@/features/product-contracts/server/studio-cpu-render-provenance';
import { productTerms } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { productContracts, productEngagements, sharedJobs } from '@/shared/db/schema';
import { planCpuProcessing } from '@/shared/media/cpu-processing';

import type { StudioCpuRenderAdmission, StudioCpuRenderAdmissionHold } from './studio-cpu-render-registration';

type ReserveInput = Parameters<StudioCpuRenderAdmission['reserve']>[0];
type Outcome = Parameters<StudioCpuRenderAdmissionHold['settle']>[0];
type Ledger = Pick<ReturnType<typeof createProductContractService>, 'reserve' | 'settleUsage' | 'recordCapabilityReceipt' | 'settleRecordedCapability'>;

type Approval = { engagementId: string; rateVersion: string };
type Dependencies = {
  ledger: Ledger;
  authorize(input: ReserveInput): Promise<Approval | null>;
  /** Trusted server policy, not a request price. Must include a provider cost ceiling. */
  selectPrice(input: ReserveInput, approval: Approval): Promise<unknown | null>;
  /** Trusted metering evidence for this exact job/plan/lease, not an estimate. */
  measure(input: ReserveInput, outcome: Outcome): Promise<unknown | null>;
};

/** Same operation identity as executeAndStoreCpuRender's private output key. */
export function studioCpuRenderUsageKey(input: ReserveInput) {
  const { job, plan } = input;
  return studioCpuRenderOutputIdentity({ tenantId: job.tenantId, projectId: job.projectId,
    contractId: plan.contractId, jobId: job.id }).requestKey;
}

/** Durable commercial bridge. No implicit tariff, no invented measurement, no
 * resubmission on a duplicate reservation. Unknown usage retains the hold. */
export function createStudioCpuRenderLedgerAdmission(deps: Dependencies): StudioCpuRenderAdmission {
  return {
    async reserve(input) {
      const { job, plan, signal } = input;
      signal.throwIfAborted();
      if (job.product !== 'studio' || job.operation !== 'studio-cpu-render-v1' ||
          job.requestSha256 !== plan.requestSha256 || job.state.status !== 'leased') return null;
      const approval = await deps.authorize(input);
      if (!approval) return null;
      const selected = await deps.selectPrice(input, approval);
      if (!selected) return null;
      const pricing = normalizeCapabilityPrice(selected);
      if (pricing.price.projectId !== job.projectId || pricing.price.rateVersion !== approval.rateVersion ||
          pricing.price.provider !== 'studio-cpu' || pricing.price.version !== 'cpu-processing-v1' ||
          pricing.providerReserved === null) throw new Error('Studio CPU render price unavailable.');
      signal.throwIfAborted();
      const current = await deps.authorize(input);
      if (!current || current.engagementId !== approval.engagementId || current.rateVersion !== approval.rateVersion) return null;
      signal.throwIfAborted();
      const scope = { productKey: 'studio' as const, tenantId: job.tenantId, engagementId: approval.engagementId };
      const key = studioCpuRenderUsageKey(input);
      const hold = await deps.ledger.reserve(scope, plan.contractId, key, 'video-render', pricing.reserved,
        new Date(), approval.rateVersion, pricing.price);
      if (!hold.created) return null;
      if (hold.rateVersion !== approval.rateVersion) throw new Error('Studio CPU render reservation mismatch.');
      return {
        async settle(outcome) {
          const evidence = await deps.measure(input, outcome);
          if (!evidence) throw new Error('Studio CPU render measurement requires reconciliation.');
          const receipt = normalizeCapabilityReceipt(evidence);
          if (receipt.outputArtifact || receipt.videoReview) throw new Error('Unexpected CPU meter output evidence.');
          calculateCapabilityCharge(pricing.price, receipt);
          await deps.ledger.recordCapabilityReceipt(scope, plan.contractId, key, receipt);
          await deps.ledger.settleRecordedCapability(scope, plan.contractId, key);
        },
        async release() {
          await deps.ledger.settleUsage(scope, plan.contractId, key, { status: 'not-dispatched' });
        },
        async reconcile() {
          await deps.ledger.settleUsage(scope, plan.contractId, key, { status: 'unknown' });
        },
      };
    },
  };
}

/** Server composition used only by a separately enabled Studio CPU worker.
 * Verify live lease, funded agreement scope and pinned source rights before
 * reserving. The existing contract ledger enforces allowance and cost ceiling. */
export function createStudioCpuRenderCommercialAdmission(database: Database,
  policy: Pick<Dependencies, 'selectPrice' | 'measure'>): StudioCpuRenderAdmission {
  const rights = createStudioArtifactRightsService(database);
  return createStudioCpuRenderLedgerAdmission({
    ...policy,
    ledger: createProductContractService(database),
    async authorize({ job, plan, signal }) {
      signal.throwIfAborted();
      const [lease] = await database.select({ id: sharedJobs.id }).from(sharedJobs)
        .where(and(eq(sharedJobs.id, job.id), eq(sharedJobs.product, 'studio'),
          eq(sharedJobs.operation, 'studio-cpu-render-v1'), eq(sharedJobs.tenantId, job.tenantId),
          eq(sharedJobs.projectId, job.projectId), eq(sharedJobs.requestSha256, plan.requestSha256),
          sql`${sharedJobs.state}->>'status' = 'leased'`, sql`${sharedJobs.state}->>'token' = ${job.state.token}`,
          gt(sharedJobs.leaseUntil, sql`clock_timestamp()`)));
      if (!lease) return null;
      const [row] = await database.select({ contract: productContracts, engagementId: productEngagements.id })
        .from(productContracts).innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
        .where(and(eq(productContracts.id, plan.contractId), eq(productEngagements.tenantId, job.tenantId),
          eq(productEngagements.productKey, 'studio'))).limit(1);
      const now = new Date();
      if (!row || row.contract.status !== 'active' || !row.contract.acceptedAt || !row.contract.provisionedAt ||
          row.contract.startsAt > now || row.contract.endsAt <= now) return null;
      const terms = productTerms.parse(row.contract.terms);
      if (!terms.studioProjectIds?.includes(job.projectId) || !terms.capabilities.includes('video-render')) return null;
      const scope = { product: 'studio' as const, tenantId: job.tenantId, projectId: job.projectId };
      for (const source of planCpuProcessing(plan.request).sources) {
        const grant = await rights.resolveUse({ scope, artifactId: source.artifactId, contractId: plan.contractId,
          capability: 'video-render', termsSha256: row.contract.termsSha256 });
        if (!grant || grant.revisionId !== source.revisionId || grant.sha256 !== source.sha256 ||
            grant.rightsDecisionId !== source.rightsDecisionId ||
            grant.contentType !== ('contentType' in source ? source.contentType : 'video/mp4')) return null;
      }
      signal.throwIfAborted();
      return { engagementId: row.engagementId, rateVersion: terms.rateVersion };
    },
  });
}

import { z } from 'zod';

import { calculateCapabilityCharge, normalizeCapabilityPrice, normalizeCapabilityReceipt } from '@/features/product-contracts/server/capability-accounting';
import type { CapabilityPriceSnapshot } from '@/features/product-contracts/server/capability-accounting';
import type { createProductContractService } from '@/features/product-contracts/server/service';
import type { productContractUsage } from '@/shared/db/schema';
import { indexCacheKey, videoIndexScopeSchema } from '@/shared/media/video-index-lifecycle';
import type { VideoIndexScope } from '@/shared/media/video-index-lifecycle';

type Ledger = Pick<ReturnType<typeof createProductContractService>, 'reserve' | 'settleUsage' | 'recordCapabilityReceipt' | 'settleRecordedCapability'>;
type Hold = Pick<typeof productContractUsage.$inferSelect, 'capability' | 'status' | 'pricingSnapshot' | 'providerReceipt' |
  'reservedMinor' | 'actualMinor' | 'reservedProviderCostUsdMicros' | 'actualProviderCostUsdMicros'>;
type Approval = { engagementId: string; rateVersion: string };
type Terminal = 'completed' | 'failed';
export type StudioIndexCommercialPolicy = {
  selectPrice(scope: VideoIndexScope, approval: Approval, signal: AbortSignal): Promise<unknown | null>;
  measure(scope: VideoIndexScope, providerId: string, terminal: Terminal, price: CapabilityPriceSnapshot, signal: AbortSignal): Promise<unknown | null>;
};
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);

/** One durable commercial hold per immutable index scope; no default tariff or
 * assumption that provider completion proves billable usage. */
export function createStudioIndexCommercialBridge(deps: StudioIndexCommercialPolicy & {
  ledger: Ledger;
  authorize(scope: VideoIndexScope, signal: AbortSignal): Promise<Approval>;
  readHold(contractId: string, requestKey: string): Promise<Hold | null>;
  submit(scope: VideoIndexScope, key: string, signal: AbortSignal): Promise<string>;
}) {
  async function context(raw: VideoIndexScope, key: string, signal: AbortSignal) {
    const scope = videoIndexScopeSchema.parse(raw);
    signal.throwIfAborted();
    if (scope.product !== 'studio' || await indexCacheKey(scope) !== key) throw new Error('Studio index scope unavailable.');
    const approval = await deps.authorize(scope, signal);
    signal.throwIfAborted();
    return { scope, approval, requestKey: 'video-index:' + key,
      contract: { productKey: 'studio' as const, tenantId: scope.tenantId, engagementId: approval.engagementId } };
  }
  function assertPrice(raw: unknown, scope: VideoIndexScope, approval: Approval) {
    const pricing = normalizeCapabilityPrice(raw);
    if (pricing.providerReserved === null || pricing.price.projectId !== scope.projectId ||
        pricing.price.rateVersion !== approval.rateVersion || pricing.price.provider !== 'azure-video-indexer' ||
        pricing.price.version !== scope.version) throw new Error('Studio index tariff unavailable.');
    return pricing;
  }
  return {
    async reserveAndSubmit(raw: VideoIndexScope, key: string, signal: AbortSignal) {
      const { scope, approval, requestKey, contract } = await context(raw, key, signal);
      const selected = await deps.selectPrice(scope, approval, signal);
      if (!selected) throw new Error('Studio index tariff unavailable.');
      const pricing = assertPrice(selected, scope, approval);
      signal.throwIfAborted();
      const hold = await deps.ledger.reserve(contract, scope.contractId, requestKey, 'video-analysis',
        pricing.reserved, new Date(), approval.rateVersion, pricing.price);
      if (!hold.created) throw new Error('Studio index operation already claimed.');
      let dispatchStarted = false;
      try {
        const current = await deps.authorize(scope, signal);
        if (hold.rateVersion !== approval.rateVersion || current.engagementId !== approval.engagementId ||
            current.rateVersion !== approval.rateVersion) throw new Error('Studio index agreement changed.');
        signal.throwIfAborted();
        dispatchStarted = true;
        return id.parse(await deps.submit(scope, key, signal));
      } catch (error) {
        await deps.ledger.settleUsage(contract, scope.contractId, requestKey, {
          status: dispatchStarted ? 'unknown' : 'not-dispatched',
        });
        throw error;
      }
    },
    async settleTerminal(raw: VideoIndexScope, key: string, rawProviderId: string, terminal: Terminal, signal: AbortSignal) {
      const providerId = id.parse(rawProviderId);
      const { scope, approval, requestKey, contract } = await context(raw, key, signal);
      const hold = await deps.readHold(scope.contractId, requestKey);
      if (!hold || hold.capability !== 'video-analysis' || !['held', 'settled'].includes(hold.status) ||
          !hold.pricingSnapshot) return false;
      const pricing = assertPrice(hold.pricingSnapshot, scope, approval);
      if (hold.reservedMinor !== pricing.reserved || hold.reservedProviderCostUsdMicros !== pricing.providerReserved) return false;
      const rawReceipt = hold.providerReceipt ?? (hold.status === 'held'
        ? await deps.measure(scope, providerId, terminal, pricing.price, signal) : null);
      if (!rawReceipt) return false;
      const receipt = normalizeCapabilityReceipt(rawReceipt);
      if (receipt.providerRequestId !== providerId || receipt.outputArtifact || receipt.videoReview ||
          receipt.usage.status !== 'reported') return false;
      const charges = calculateCapabilityCharge(pricing.price, receipt);
      if (hold.status === 'settled') return hold.actualMinor === charges.actual &&
        hold.actualProviderCostUsdMicros === charges.providerActual;
      const current = await deps.authorize(scope, signal);
      if (current.engagementId !== approval.engagementId || current.rateVersion !== approval.rateVersion) return false;
      signal.throwIfAborted();
      await deps.ledger.recordCapabilityReceipt(contract, scope.contractId, requestKey, receipt);
      await deps.ledger.settleRecordedCapability(contract, scope.contractId, requestKey);
      return true;
    },
  };
}

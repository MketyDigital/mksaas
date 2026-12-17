import { normalizeCapabilityPrice } from '@/features/product-contracts/server/capability-accounting';
import type { ContractScope, createProductContractService } from '@/features/product-contracts/server/service';
import { studioCapabilityRequestKey } from '@/features/product-contracts/server/studio-capability-keys';
import type { StudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';

import type { CapabilityRoute, SharedCapabilityRequest } from '../providers/capability-contracts';
import type { executeScopedCapability } from '../providers/capability-runtime';

type Admit = Parameters<typeof executeScopedCapability>[0]['admit'];
type Ledger = Pick<ReturnType<typeof createProductContractService>, 'reserve' | 'settleUsage' | 'recordCapabilityReceipt' | 'settleRecordedCapability'>;

// Rates must come from a trusted, approved server-side policy, never a request.
// Customer rates use contract minor units. Provider rates use USD micros.
// Decimal strings preserve fractional quantities and rates.
export type StudioCapabilityPrice = {
  arithmetic?: 'decimal-v1';
  rateVersion: string;
  routeId: string;
  provider: string;
  deployment: string;
  version: string;
  meters: ReadonlyArray<{ meter: string; maxQuantity: bigint | string; minorPerUnit: bigint | string; providerUsdMicrosPerUnit: bigint | string }>;
};

function priceDecimal(value: unknown): string {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return value;
  throw new Error('Invalid Studio meter price.');
}

/** Internal bridge only. The trusted authorizer checks seat, project, agreement
 * and artifact rights before reserving and again before dispatch. The real
 * product contract ledger enforces the funded agreement and its Ops-approved
 * cost envelope. Cross-product costs are monitored, not an admission stop.
 * No customer endpoint is enabled.
 */
export function createStudioCapabilityAdmission(input: {
  ledger: Ledger;
  contract: ContractScope;
  contractId: string;
  projectId: string;
  authorize: StudioWorkAuthorizer;
  beforeDispatch?(): Promise<void>;
  price(request: SharedCapabilityRequest, route: CapabilityRoute): Promise<StudioCapabilityPrice | null>;
}): Admit {
  return async (request, adapter) => {
    const { scope } = request;
    if (
      scope.product !== 'studio' ||
      input.contract.productKey !== 'studio' ||
      scope.tenantId !== input.contract.tenantId ||
      scope.projectId !== input.projectId ||
      !['azure-direct', 'external'].includes(adapter.route.billingClass)
    ) throw new Error('Studio capability scope or billing mode is unavailable.');

    const route = { ...adapter.route };
    const selected = await input.price(request, route);
    if (!selected || !selected.rateVersion || selected.routeId !== route.id ||
      selected.provider !== route.provider || selected.deployment !== route.deployment ||
      selected.version !== route.version) throw new Error('Studio capability has no approved price.');
    const meters = selected.meters.map(({ meter, maxQuantity, minorPerUnit, providerUsdMicrosPerUnit }) => ({
      meter, maxQuantity: priceDecimal(maxQuantity), minorPerUnit: priceDecimal(minorPerUnit),
      providerUsdMicrosPerUnit: priceDecimal(providerUsdMicrosPerUnit),
    }));
    const fractional = meters.some(({ maxQuantity, minorPerUnit, providerUsdMicrosPerUnit }) =>
      [maxQuantity, minorPerUnit, providerUsdMicrosPerUnit].some((value) => value.includes('.')));
    const { price, reserved, providerReserved } = normalizeCapabilityPrice({
      arithmetic: fractional ? 'decimal-v1' : selected.arithmetic,
      projectId: scope.projectId, rateVersion: selected.rateVersion,
      routeId: route.id, provider: route.provider, deployment: route.deployment, version: route.version,
      meters,
    });
    if (providerReserved === null) throw new Error('Invalid Studio meter price.');
    const artifactIds = request.capability === 'image' ? request.referenceArtifactIds
      : request.capability === 'transcription' || request.capability === 'video-analysis' ? [request.artifactId] : [];
    const authorization = { contract: input.contract, contractId: input.contractId, scope,
      capability: request.capability, rateVersion: selected.rateVersion, artifactIds };
    await input.authorize(authorization);
    // Deliberately exclude route and request body: changing either must not
    // permit a second dispatch for the same scoped operation key.
    const key = studioCapabilityRequestKey(scope.projectId, scope.idempotencyKey);
    const hold = await input.ledger.reserve(
      input.contract, input.contractId, key, request.capability, reserved, new Date(), selected.rateVersion,
      price,
    );
    if (!hold.created) throw new Error('Studio capability was already claimed.');
    return {
      async beginDispatch() {
        await input.authorize(authorization);
        await input.beforeDispatch?.();
      },
      async complete(result) {
        const { receipt } = result;
        if (hold.rateVersion !== selected.rateVersion ||
          receipt.routeId !== route.id || receipt.provider !== route.provider ||
          receipt.deployment !== route.deployment || receipt.version !== route.version ||
          result.output.capability !== request.capability) throw new Error('Studio capability receipt requires reconciliation.');
        if (result.output.capability === 'image' || result.output.capability === 'speech-synthesis') {
          await input.ledger.recordCapabilityReceipt(input.contract, input.contractId, key, receipt, result.output.artifactIds);
        } else {
          await input.ledger.recordCapabilityReceipt(input.contract, input.contractId, key, receipt);
        }
        await input.ledger.settleRecordedCapability(input.contract, input.contractId, key);
      },
      async reconcile({ dispatched }) {
        await input.ledger.settleUsage(input.contract, input.contractId, key, {
          status: dispatched ? 'unknown' : 'not-dispatched',
        });
      },
    };
  };
}

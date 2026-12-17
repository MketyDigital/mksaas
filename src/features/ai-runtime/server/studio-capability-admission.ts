import { createHash } from 'node:crypto';

import type { ContractScope, createProductContractService } from '@/features/product-contracts/server/service';

import type { CapabilityRoute, SharedCapabilityRequest } from '../providers/capability-contracts';
import type { executeScopedCapability } from '../providers/capability-runtime';

type Admit = Parameters<typeof executeScopedCapability>[0]['admit'];
type Ledger = Pick<ReturnType<typeof createProductContractService>, 'reserve' | 'settleUsage'>;

// Rates must come from a trusted, approved server-side policy, never a request.
// All amounts are in the contract currency's minor units. Each meter is bounded.
export type StudioCapabilityPrice = {
  rateVersion: string;
  routeId: string;
  provider: string;
  deployment: string;
  version: string;
  meters: ReadonlyArray<{ meter: string; maxQuantity: bigint; minorPerUnit: bigint }>;
};

/** Internal bridge only. Caller must authorize named seat, project, agreement
 * and artifact rights, resolve a priced route and enforce provider cost limits.
 * No customer endpoint or provider is enabled by this factory.
 */
export function createStudioCapabilityAdmission(input: {
  ledger: Ledger;
  contract: ContractScope;
  contractId: string;
  projectId: string;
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
    const meters = new Map<string, { maxQuantity: bigint; minorPerUnit: bigint }>();
    let reserved = 0n;
    const maxMinor = 9_999_999_999_999_999n;
    for (const { meter, maxQuantity, minorPerUnit } of selected.meters) {
      if (!/^[a-z][a-z0-9-]{0,79}$/.test(meter) || meters.has(meter) ||
        typeof maxQuantity !== 'bigint' || maxQuantity < 0n ||
        typeof minorPerUnit !== 'bigint' || minorPerUnit <= 0n) throw new Error('Invalid Studio meter price.');
      meters.set(meter, { maxQuantity, minorPerUnit });
      reserved += maxQuantity * minorPerUnit;
    }
    if (reserved <= 0n || reserved > maxMinor || meters.size > 32) throw new Error('Invalid Studio reservation.');
    // Deliberately exclude route and request body: changing either must not
    // permit a second dispatch for the same scoped operation key.
    const key = 'capability:' + createHash('sha256').update(JSON.stringify([
      scope.projectId, scope.idempotencyKey,
    ])).digest('hex');
    const hold = await input.ledger.reserve(
      input.contract, input.contractId, key, request.capability, reserved, new Date(), selected.rateVersion,
    );
    if (!hold.created) throw new Error('Studio capability was already claimed.');
    return {
      async complete(result) {
        const { receipt } = result;
        if (hold.rateVersion !== selected.rateVersion ||
          receipt.routeId !== route.id || receipt.provider !== route.provider ||
          receipt.deployment !== route.deployment || receipt.version !== route.version ||
          result.output.capability !== request.capability ||
          receipt.usage.status !== 'reported') throw new Error('Studio capability usage requires reconciliation.');
        const seen = new Set<string>();
        let actual = 0n;
        for (const { meter, quantity } of receipt.usage.units) {
          const price = meters.get(meter);
          if (!price || seen.has(meter) || !/^(0|[1-9][0-9]{0,15})$/.test(quantity)) {
            throw new Error('Studio capability meter requires reconciliation.');
          }
          const count = BigInt(quantity);
          if (count > price.maxQuantity) throw new Error('Studio capability exceeded its reservation.');
          seen.add(meter);
          actual += count * price.minorPerUnit;
        }
        if (seen.size !== meters.size || actual > reserved) throw new Error('Studio capability usage is incomplete.');
        await input.ledger.settleUsage(input.contract, input.contractId, key, { status: 'measured', actualMinor: actual });
      },
      async reconcile({ dispatched }) {
        await input.ledger.settleUsage(input.contract, input.contractId, key, {
          status: dispatched ? 'unknown' : 'not-dispatched',
        });
      },
    };
  };
}

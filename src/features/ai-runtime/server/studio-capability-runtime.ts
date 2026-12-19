import type { NextRequest } from 'next/server';

import { createProductContractService } from '@/features/product-contracts/server/service';
import { isStudioGeneratedCapability, studioCapabilityRequestKey, studioGeneratedOutputKey } from '@/features/product-contracts/server/studio-capability-keys';
import { createStudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';
import type { Database } from '@/shared/db';
import { claimScopedDispatch, sharedScopedControlsEnabled } from '@/shared/infrastructure/shared-runtime-controls';

import { createStudioCapabilityAdmission, type StudioCapabilityPrice } from './studio-capability-admission';
import { capabilityRequestSchema, type SharedCapabilityAdapter, type SharedCapabilityRequest } from '../providers/capability-contracts';
import { executeScopedCapability } from '../providers/capability-runtime';

type RouteSelection = { adapter: SharedCapabilityAdapter; price: StudioCapabilityPrice; beforeDispatch?(): Promise<void> };
type Scope = Omit<SharedCapabilityRequest['scope'], 'idempotencyKey'>;

/** Server-owned composition; never select a provider from
 * customer input. Resolver must use approved configuration and exact tariffs.
 * Return the internal result only to a trusted caller; customer projections
 * and generated-output publication remain separate authorization boundaries.
 */
export function createStudioCapabilityRuntime(input: {
  database: Database;
  request: NextRequest;
  selectRoute(capability: SharedCapabilityRequest['capability'], scope: Scope, request: SharedCapabilityRequest, rateVersion: string): Promise<RouteSelection | null>;
}) {
  const ledger = createProductContractService(input.database);
  const authorize = createStudioWorkAuthorizer({ database: input.database, request: input.request });
  return async (command: { contractId: string; engagementId: string; scope: Scope; request: unknown; signal: AbortSignal }) => {
    const { scope, signal, contractId, engagementId } = command;
    const request = capabilityRequestSchema.parse(command.request);
    if (scope.product !== 'studio' || request.scope.product !== 'studio' ||
      request.scope.tenantId !== scope.tenantId || request.scope.projectId !== scope.projectId) throw new Error('Studio work scope unavailable.');
    signal.throwIfAborted();
    const contract = { productKey: 'studio' as const, tenantId: scope.tenantId, engagementId };
    const entitlement = await ledger.access(contract, contractId);
    if (!entitlement?.capabilities.includes(request.capability)) throw new Error('Studio work unavailable.');
    const artifactIds = request.capability === 'image' ? request.referenceArtifactIds
      : request.capability === 'transcription' || request.capability === 'video-analysis' ? [request.artifactId] : [];
    await authorize({ contract, contractId, scope, capability: request.capability, rateVersion: entitlement.rateVersion, artifactIds });
    const selected = await input.selectRoute(request.capability, scope, request, entitlement.rateVersion);
    if (!selected || selected.price.rateVersion !== entitlement.rateVersion) throw new Error('Studio approved route unavailable.');
    const { adapter, price } = selected;
    // Only the transport sees the contract-bound output key. Admission still
    // uses the original operation identity and cannot be bypassed by changing it.
    const boundAdapter: SharedCapabilityAdapter = isStudioGeneratedCapability(request.capability) ? {
      route: adapter.route,
      execute: (work, stop, progress) => adapter.execute({
        ...work, scope: { ...work.scope, idempotencyKey: studioGeneratedOutputKey(contractId,
          studioCapabilityRequestKey(work.scope.projectId, work.scope.idempotencyKey)) },
      }, stop, progress),
    } : adapter;
    return executeScopedCapability({
      request, scope, routeId: adapter.route.id, billingMode: 'managed', signal, resolve: async () => boundAdapter,
      admit: createStudioCapabilityAdmission({ ledger, contract, contractId, projectId: scope.projectId,
        authorize, price: async () => price, beforeDispatch: async () => {
          await selected.beforeDispatch?.();
          if (sharedScopedControlsEnabled()) await input.database.transaction((tx) => claimScopedDispatch(tx, { tenantId: scope.tenantId, product: 'studio' }));
        } }),
    });
  };
}

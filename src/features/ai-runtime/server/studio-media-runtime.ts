import { and, eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { createStudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';
import { productTerms } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { productContracts as contracts, productEngagements as engagements } from '@/shared/db/schema';
import type { VideoIndexScope } from '@/shared/media/video-index-lifecycle';

import { createStudioCpuRenderCommercialAdmission } from './studio-cpu-render-admission';
import { createStudioCpuRenderWorkerRegistration } from './studio-cpu-render-registration';
import { configuredStudioIndexerAliasStorage, createStudioIndexerAliasStore } from './studio-indexer-alias-store';
import { createStudioMediaPolicies } from './studio-media-policies';
import { createStudioVideoAnalysisRuntime } from './studio-video-analysis-runtime';

function tariff(row: { id: string; rateVersion: string }, policy: {
  minorPerUnit: string; providerUsdMicrosPerUnit: string;
}, projectId: string, kind: 'cpu-render' | 'video-index', maxQuantity: number, deployment: string, version: string) {
  return { arithmetic: 'decimal-v1' as const, routeId: row.id, rateVersion: row.rateVersion, projectId,
    provider: kind === 'cpu-render' ? 'studio-cpu' : 'azure-video-indexer', deployment, version,
    meters: [{ meter: kind === 'cpu-render' ? 'worker-wall-seconds' : 'index-seconds', maxQuantity: String(maxQuantity),
      minorPerUnit: policy.minorPerUnit, providerUsdMicrosPerUnit: policy.providerUsdMicrosPerUnit }] };
}

/** Selects an explicitly enabled agreement/project tariff. No default prices
 * or provider credentials are inferred from a customer request. */
export async function studioMediaTariff(database: Database, input: {
  tenantId: string; projectId: string; contractId: string;
}, kind: 'cpu-render' | 'video-index') {
  const [row] = await database.select({ contract: contracts }).from(contracts)
    .innerJoin(engagements, eq(engagements.id, contracts.engagementId))
    .where(and(eq(contracts.id, input.contractId), eq(engagements.tenantId, input.tenantId),
      eq(engagements.productKey, 'studio'))).limit(1);
  const now = new Date();
  if (!row || row.contract.status !== 'active' || !row.contract.acceptedAt || !row.contract.provisionedAt ||
    row.contract.startsAt > now || row.contract.endsAt <= now) return null;
  const terms = productTerms.parse(row.contract.terms);
  if (!terms.studioProjectIds?.includes(input.projectId) ||
    !terms.capabilities.includes(kind === 'cpu-render' ? 'video-render' : 'video-analysis')) return null;
  return createStudioMediaPolicies(database).select({ ...input, rateVersion: terms.rateVersion, kind });
}

export function createStudioMeteredRenderRegistration(database: Database) {
  if (process.env.MKETY_STUDIO_CPU_RENDER_ENABLED !== 'true') return null;
  const timing = new Map<string, { started: number; price?: ReturnType<typeof tariff> }>();
  const base = createStudioCpuRenderCommercialAdmission(database, {
    async selectPrice({ job, plan }, approval) {
      const selected = await studioMediaTariff(database, { tenantId: job.tenantId, projectId: job.projectId,
        contractId: plan.contractId }, 'cpu-render');
      if (!selected || selected.policy.kind !== 'cpu-render' || selected.row.rateVersion !== approval.rateVersion) return null;
      const price = tariff(selected.row, selected.policy, job.projectId, 'cpu-render', selected.policy.maxSeconds,
        'isolated-cpu-worker-v1', 'cpu-processing-v1');
      const entry = timing.get(job.id);
      if (!entry) return null;
      entry.price = price;
      return price;
    },
    async measure({ job }) {
      const entry = timing.get(job.id);
      if (!entry?.price) return null;
      const quantity = Math.max(1, Math.ceil((performance.now() - entry.started) / 1000));
      if (quantity > Number(entry.price.meters[0]?.maxQuantity)) return null;
      return { routeId: entry.price.routeId, provider: entry.price.provider, deployment: entry.price.deployment,
        version: entry.price.version, usage: { status: 'reported', units: [{ meter: 'worker-wall-seconds', quantity: String(quantity) }] } };
    },
  });
  const registration = createStudioCpuRenderWorkerRegistration(database, {
    async reserve(input) {
      if (timing.has(input.job.id)) return null;
      timing.set(input.job.id, { started: performance.now() });
      try {
        const hold = await base.reserve(input);
        if (!hold) { timing.delete(input.job.id); return null; }
        return {
          async settle(outcome) { try { await hold.settle(outcome); } finally { timing.delete(input.job.id); } },
          async release() { try { await hold.release(); } finally { timing.delete(input.job.id); } },
          async reconcile(outcome) { try { await hold.reconcile(outcome); } finally { timing.delete(input.job.id); } },
        };
      } catch (error) { timing.delete(input.job.id); throw error; }
    },
  }, fetch, async (job, plan) => {
    const scope = { tenantId: job.tenantId, projectId: job.projectId, contractId: plan.contractId };
    const selected = await studioMediaTariff(database, scope, 'cpu-render');
    if (!selected || selected.policy.kind !== 'cpu-render' || !selected.policy.largeExport) return null;
    const pinned = JSON.stringify(selected.policy);
    const { maxBytes, capacityBytes } = selected.policy.largeExport;
    return { policyId: selected.row.id, maxBytes, capacityBytes: BigInt(capacityBytes), async assertCurrent(signal) {
      signal.throwIfAborted();
      const current = await studioMediaTariff(database, scope, 'cpu-render');
      if (!current || current.row.id !== selected.row.id || JSON.stringify(current.policy) !== pinned) throw new Error('Export policy changed.');
      signal.throwIfAborted();
    } };
  });
  return registration;
}

export async function createStudioMeteredAnalysis(database: Database, request: NextRequest, input: {
  tenantId: string; projectId: string; contractId: string;
}) {
  const selected = await studioMediaTariff(database, input, 'video-index');
  if (!selected || selected.policy.kind !== 'video-index') return null;
  const policy = selected.policy;
  const policies = createStudioMediaPolicies(database);
  async function current(scope: Pick<VideoIndexScope, 'tenantId' | 'projectId' | 'contractId'>) {
    const active = await studioMediaTariff(database, scope, 'video-index');
    if (!active || active.row.id !== selected!.row.id || active.policy.kind !== 'video-index' ||
      JSON.stringify(active.policy) !== JSON.stringify(policy)) return null;
    return active;
  }
  const storage = configuredStudioIndexerAliasStorage();
  const reserveAliases = process.env.MKETY_STUDIO_INDEXER_ALIAS_RESERVATIONS_ENABLED === 'true' && policy.aliasCapacityBytes !== undefined;
  const aliases = storage && createStudioIndexerAliasStore({ database, storage,
    reservationCapacityBytes: reserveAliases ? BigInt(policy.aliasCapacityBytes!) : undefined,
    async authorizeCurrentScope(scope, signal) {
      signal.throwIfAborted();
      if (!await current(scope)) throw new Error('Studio analysis tariff unavailable.');
    },
  });
  return createStudioVideoAnalysisRuntime({ database, request, indexerConfig: policy.indexer,
    managedSource: storage && aliases ? { storage: { account: storage.account, container: storage.container },
      async inspect(source, signal) {
        // The analysis source runtime already checked the authenticated seat and exact media rights.
        // Only reserve after the read-only lookup establishes that this exact source is missing.
        const state = await aliases.inspectApproved(source, signal);
        if (state.state !== 'unavailable' || !reserveAliases) return state;
        const authorizer = createStudioWorkAuthorizer({ database, request });
        const [agreement] = await database.select({ engagementId: contracts.engagementId, terms: contracts.terms }).from(contracts)
          .where(eq(contracts.id, source.contractId)).limit(1);
        if (!agreement || !await current(source)) throw new Error('Studio analysis tariff unavailable.');
        await authorizer({ contract: { productKey: 'studio', tenantId: source.tenantId, engagementId: agreement.engagementId },
          contractId: source.contractId, scope: { product: 'studio', tenantId: source.tenantId, projectId: source.projectId },
          capability: 'video-analysis', rateVersion: productTerms.parse(agreement.terms).rateVersion, artifactIds: [source.artifactId] });
        signal.throwIfAborted();
        await aliases.reserveApproved(source, signal);
        return aliases.inspectApproved(source, signal);
      } } : undefined,
    async admitProbe(plan, signal) {
      signal.throwIfAborted();
      if (!await current(plan)) throw new Error('Studio analysis tariff unavailable.');
    },
    policy: {
      async selectPrice(scope, approval, signal) {
        signal.throwIfAborted();
        const active = await current(scope);
        if (!active || scope.sourceDurationMs > policy.maxSourceMs || active.row.rateVersion !== approval.rateVersion) return null;
        return tariff(active.row, policy, scope.projectId, 'video-index', Math.ceil(scope.sourceDurationMs / 1000),
          policy.indexer.accountId, scope.version);
      },
      async measure(scope, providerId, _terminal, _price, signal) {
        signal.throwIfAborted();
        return policies.indexEvidence(scope, providerId);
      },
    },
  });
}

export const studioAnalysisCommand = z.strictObject({ tenantId: z.uuid(), projectId: z.uuid(), contractId: z.uuid(),
  artifactId: z.uuid(), operationKey: z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/), question: z.string().trim().min(1).max(2000) });

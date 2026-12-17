import { and, eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';

import { hasEntitlement } from '@/features/entitlements/server/resolver';
import {
  assertCapabilityReceiptIdentity, calculateCapabilityCharge, normalizeCapabilityPrice, normalizeCapabilityReceipt,
} from '@/features/product-contracts/server/capability-accounting';
import { AI_CREDIT_RESERVATION_ERROR_CODES } from '@/features/usage-credits/server/ai-reservation-engine';
import { db } from '@/shared/db/cloudflare';
import { withRequestDatabase } from '@/shared/db/request';
import { aiRequests, projects } from '@/shared/db/schema';

import {
  admitAiCommercialRequest, AI_COMMERCIAL_ADMISSION_ERROR_CODES, releaseAiCommercialRequest, settleAiCommercialRequest,
} from './commercial-admission';
import { conservativeInputTokenUpperBound } from './commercial-estimation';
import type { SharedCapabilityRequest } from '../providers/capability-contracts';
import type { executeScopedCapability } from '../providers/capability-runtime';

type Admit = Parameters<typeof executeScopedCapability>[0]['admit'];
type LanguageRequest = Extract<SharedCapabilityRequest, { capability: 'language' }>;
export type WorkspaceLanguageTariff = {
  rateVersion: string;
  input: { credits: string; usdMicros: string };
  cachedInput: { credits: string; usdMicros: string };
  output: { credits: string; usdMicros: string };
  nativeSearch?: { credits: string; usdMicros: string; maxRequests: number };
};

export function priceWorkspaceLanguage(request: LanguageRequest, tariff: WorkspaceLanguageTariff) {
  const bytes = new TextEncoder().encode(JSON.stringify(request.messages)).byteLength;
  if (bytes > 64_000 || request.maxOutputTokens > 8192) throw new Error('Workspace language request exceeds limits.');
  const inputBound = conservativeInputTokenUpperBound(bytes);
  const meter = (name: string, limit: bigint, rate: WorkspaceLanguageTariff['input']) => ({
    meter: name, maxQuantity: limit.toString(), minorPerUnit: rate.credits, providerUsdMicrosPerUnit: rate.usdMicros,
  });
  // The two input meters share an overall bound, checked again at settlement.
  const meters = [
    meter('input-tokens', inputBound, tariff.input), meter('cached-input-tokens', inputBound, tariff.cachedInput),
    meter('output-tokens', BigInt(request.maxOutputTokens), tariff.output),
  ];
  if (request.search === 'native') {
    const search = tariff.nativeSearch;
    if (!search || !Number.isInteger(search.maxRequests) || search.maxRequests < 1 || search.maxRequests > 10) {
      throw new Error('Workspace native search has no bounded tariff.');
    }
    meters.push(meter('web-search-requests', BigInt(search.maxRequests), search));
  }
  return { inputBound, meters };
}

/** Server-only admission. Caller resolves the project member, exact route and approved tariff. */
export function createWorkspaceCapabilityAdmission(config: {
  tenantId: string;
  projectId: string;
  routeId: string;
  tariff: WorkspaceLanguageTariff;
  dailyProviderLimitUsdMicros: bigint;
}): Admit {
  return async (request, adapter) => {
    const { tenantId, projectId, tariff, dailyProviderLimitUsdMicros } = config;
    if (request.capability !== 'language' || request.scope.product !== 'ai-workspace' ||
      request.scope.tenantId !== tenantId || request.scope.projectId !== projectId ||
      adapter.route.id !== config.routeId || adapter.route.billingClass !== 'azure-direct' ||
      dailyProviderLimitUsdMicros <= 0n) throw new Error('Workspace managed capability is unavailable.');
    const { inputBound, meters } = priceWorkspaceLanguage(request, tariff);
    const route = { routeId: adapter.route.id, provider: adapter.route.provider,
      deployment: adapter.route.deployment, version: adapter.route.version };
    const { price, reserved, providerReserved } = normalizeCapabilityPrice({
      ...route, projectId, arithmetic: 'decimal-v1', rateVersion: tariff.rateVersion, meters,
    });
    if (providerReserved === null || providerReserved > dailyProviderLimitUsdMicros) {
      throw new Error('Workspace provider cost exceeds the approved limit.');
    }
    const requestId = crypto.randomUUID();
    const idempotencyKey = 'workspace-capability:' + createHash('sha256').update(
      JSON.stringify([projectId, request.scope.idempotencyKey]),
    ).digest('hex');
    const where = and(eq(aiRequests.id, requestId), eq(aiRequests.tenantId, tenantId), eq(aiRequests.projectId, projectId));
    const metadata = (fields: Record<string, unknown>) =>
      sql`${aiRequests.providerCostMetadata} || ${JSON.stringify(fields)}::jsonb`;
    const held = await withRequestDatabase(async () => {
      if (!(await hasEntitlement({ tenantId, entitlement: 'workspace.ai' }))) {
        throw new Error('Workspace AI entitlement is unavailable.');
      }
      await db.transaction(async (tx) => {
        const [project] = await tx.select({ id: projects.id }).from(projects)
          .where(and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)));
        if (!project) throw new Error('Workspace project is unavailable.');
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('mkety:workspace-capability-provider-budget'))`);
        const [total] = await tx.select({ amount: sql<string>`coalesce(sum(case
          when ${aiRequests.status} in ('admitting','authorized','reconciliation_required') then
            greatest((${aiRequests.providerCostMetadata}->>'reservedProviderCostUsdMicros')::numeric,
              (${aiRequests.providerCostMetadata}->>'providerCostUsdMicros')::numeric)
          when ${aiRequests.status} = 'completed' and ${aiRequests.startedAt} >= date_trunc('day', now(), 'UTC')
            then (${aiRequests.providerCostMetadata}->>'providerCostUsdMicros')::numeric
          else 0 end), 0)::text` }).from(aiRequests)
          .where(sql`${aiRequests.providerCostMetadata}->>'meteringProduct' = 'ai-workspace'`);
        if (BigInt(total.amount) + providerReserved > dailyProviderLimitUsdMicros) {
          throw new Error('Workspace provider cost limit reached.');
        }
        const [claimed] = await tx.insert(aiRequests).values({
          id: requestId, tenantId, projectId, idempotencyKey, modelAlias: 'workspace-capability',
          providerKey: route.provider, nativeModel: route.deployment, reservedCredits: reserved,
          status: 'admitting', providerCostMetadata: {
            meteringProduct: 'ai-workspace', price, inputBound: inputBound.toString(),
            reservedProviderCostUsdMicros: providerReserved.toString(),
          },
        }).onConflictDoNothing({ target: [aiRequests.tenantId, aiRequests.idempotencyKey] }).returning({ id: aiRequests.id });
        if (!claimed) throw new Error('Workspace capability was already claimed.');
      });
      let admission: Awaited<ReturnType<typeof admitAiCommercialRequest>> | undefined;
      try {
        admission = await admitAiCommercialRequest({ tenantId, projectId, requestId, idempotencyKey, reservedCredits: reserved });
        await db.update(aiRequests).set({ status: 'authorized', providerCostMetadata: metadata({
          creditReservationId: admission.creditReservation.id,
          budgetReservationIds: admission.budgetReservations.map(({ id }) => id),
        }) }).where(where);
        return admission;
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
        let released = !admission && (
          code === AI_CREDIT_RESERVATION_ERROR_CODES.insufficientCredits ||
          code === AI_COMMERCIAL_ADMISSION_ERROR_CODES.budgetDenied
        );
        if (admission) {
          try {
            await releaseAiCommercialRequest({ admission, reason: 'workspace_capability_admission_failed' });
            released = true;
          } catch {
            // Keep all unresolved costs visible to reconciliation.
          }
        }
        await db.update(aiRequests).set({ status: released ? 'admission_denied' : 'reconciliation_required',
          completedAt: released ? new Date() : undefined,
          errorCode: 'workspace_capability_admission_failed' }).where(where);
        throw error;
      }
    });
    return {
      complete: ({ receipt: value }) => withRequestDatabase(async () => {
        const receipt = normalizeCapabilityReceipt(value);
        assertCapabilityReceiptIdentity(price, receipt);
        await db.update(aiRequests).set({ status: 'reconciliation_required', providerCostMetadata: metadata({ receipt }) }).where(where);
        if (receipt.usage.status !== 'reported') throw new Error('Workspace usage requires reconciliation.');
        const units = new Map(receipt.usage.units.map(({ meter, quantity }) => [meter, quantity]));
        const count = (meter: string) => {
          const quantity = units.get(meter);
          if (!quantity || !/^\d+$/.test(quantity)) throw new Error('Workspace usage requires whole token and search counts.');
          return BigInt(quantity);
        };
        const cachedInputTokens = count('cached-input-tokens');
        const inputTokens = count('input-tokens') + cachedInputTokens;
        const outputTokens = count('output-tokens');
        if (request.search === 'native') count('web-search-requests');
        const measured = calculateCapabilityCharge(price, receipt);
        if (inputTokens > inputBound || measured.providerActual === null) throw new Error('Workspace usage exceeds its admitted bounds.');
        await db.update(aiRequests).set({ inputTokens, cachedInputTokens, outputTokens, providerCostMetadata: metadata({
          providerCostUsdMicros: measured.providerActual.toString(), actualCredits: measured.actual.toString(),
        }) }).where(where);
        await settleAiCommercialRequest({ admission: held, actualCredits: measured.actual });
        await db.update(aiRequests).set({ status: 'completed', settledCredits: measured.actual, completedAt: new Date() }).where(where);
      }),
      reconcile: ({ dispatched }) => withRequestDatabase(async () => {
        if (!dispatched) {
          await releaseAiCommercialRequest({ admission: held, reason: 'workspace_capability_not_dispatched' });
          await db.update(aiRequests).set({ status: 'released', completedAt: new Date() }).where(where);
          return;
        }
        await db.update(aiRequests).set({ status: 'reconciliation_required', errorCode: 'workspace_capability_unknown' })
          .where(and(where, eq(aiRequests.status, 'authorized')));
      }),
    };
  };
}

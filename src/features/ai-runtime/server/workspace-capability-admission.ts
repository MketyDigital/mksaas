import { and, eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';

import { hasEntitlement } from '@/features/entitlements/server/resolver';
import {
  assertCapabilityReceiptIdentity, normalizeCapabilityPrice, normalizeCapabilityReceipt,
} from '@/features/product-contracts/server/capability-accounting';
import { AI_CREDIT_RESERVATION_ERROR_CODES } from '@/features/usage-credits/server/ai-reservation-engine';
import { db } from '@/shared/db/cloudflare';
import { withRequestDatabase } from '@/shared/db/request';
import { runWithRequestDatabaseContext } from '@/shared/db/request-context';
import { aiRequests, projects } from '@/shared/db/schema';
import { claimScopedDispatch } from '@/shared/infrastructure/shared-runtime-controls';

import {
  admitAiCommercialRequest, AI_COMMERCIAL_ADMISSION_ERROR_CODES, releaseAiCommercialRequest, settleAiCommercialRequest,
} from './commercial-admission';
import { conservativeInputTokenUpperBound } from './commercial-estimation';
import { measureWorkspaceCapability } from './workspace-capability-measurement';
import type { SharedCapabilityAdapter, SharedCapabilityRequest } from '../providers/capability-contracts';
import type { executeScopedCapability } from '../providers/capability-runtime';
import { standardSpeechCharacters } from '../providers/speech-metering';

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

export type WorkspaceSpeechTariff = {
  rateVersion: string;
  capability: 'speech-synthesis' | 'transcription';
  quantity: number;
  artifactId?: string;
  credits: string;
  usdMicros: string;
};
function priceWorkspaceSpeech(request: SharedCapabilityRequest, tariff: WorkspaceSpeechTariff) {
  if (request.capability !== tariff.capability || !Number.isSafeInteger(tariff.quantity) || tariff.quantity < 1 ||
    (request.capability === 'speech-synthesis' && (standardSpeechCharacters(request.text) !== tariff.quantity || tariff.quantity > 2000)) ||
    (request.capability === 'transcription' && (request.artifactId !== tariff.artifactId || tariff.quantity > 120))) throw new Error('Workspace speech scope unavailable.');
  const speechMeter = tariff.capability === 'speech-synthesis' ? 'speech-characters' : 'audio-seconds';
  return { inputBound: BigInt(tariff.quantity), speechMeter, rateVersion: tariff.rateVersion,
    meters: [{ meter: speechMeter, maxQuantity: String(tariff.quantity), minorPerUnit: tariff.credits, providerUsdMicrosPerUnit: tariff.usdMicros }] };
}

/** Server-only admission. Caller resolves the project member, exact route and approved tariff. */
export function createWorkspaceCapabilityAdmission(config: {
  tenantId: string;
  projectId: string;
  routeId: string;
  authorize?(): Promise<void>;
} & ({ tariff: WorkspaceLanguageTariff; speech?: never } | { speech: WorkspaceSpeechTariff; tariff?: never })): (request: SharedCapabilityRequest, adapter: Pick<SharedCapabilityAdapter, 'route'>) => ReturnType<Admit> {
  return async (request, adapter) => {
    const { tenantId, projectId } = config;
    if (request.scope.product !== 'ai-workspace' ||
      request.scope.tenantId !== tenantId || request.scope.projectId !== projectId ||
      adapter.route.id !== config.routeId || adapter.route.capability !== request.capability || adapter.route.billingClass !== 'azure-direct') throw new Error('Workspace managed capability is unavailable.');
    await config.authorize?.();
    const selected = request.capability === 'language' && config.tariff
      ? { ...priceWorkspaceLanguage(request, config.tariff), rateVersion: config.tariff.rateVersion, speechMeter: undefined }
      : config.speech && adapter.route.provider === 'azure-speech' ? priceWorkspaceSpeech(request, config.speech) : null;
    if (!selected) throw new Error('Workspace managed capability is unavailable.');
    const { inputBound, meters, rateVersion, speechMeter } = selected;
    const route = { routeId: adapter.route.id, provider: adapter.route.provider,
      deployment: adapter.route.deployment, version: adapter.route.version };
    const { price, reserved, providerReserved } = normalizeCapabilityPrice({
      ...route, projectId, arithmetic: 'decimal-v1', rateVersion, meters,
    });
    if (providerReserved === null || providerReserved <= 0n) {
      throw new Error('Workspace provider pricing is unavailable.');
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
        const [claimed] = await tx.insert(aiRequests).values({
          id: requestId, tenantId, projectId, idempotencyKey, modelAlias: 'workspace-capability',
          providerKey: route.provider, nativeModel: route.deployment, reservedCredits: reserved,
          status: 'admitting', providerCostMetadata: {
            meteringProduct: 'ai-workspace', price, inputBound: inputBound.toString(), dispatchStarted: false,
            ...(speechMeter ? { workspaceSpeechMeter: speechMeter } : {}),
            reservedProviderCostUsdMicros: providerReserved.toString(),
          },
        }).onConflictDoNothing({ target: [aiRequests.tenantId, aiRequests.idempotencyKey] }).returning({ id: aiRequests.id });
        if (!claimed) throw new Error('Workspace capability was already claimed.');
      });
      let admission: Awaited<ReturnType<typeof admitAiCommercialRequest>> | undefined;
      try {
        admission = await db.transaction(async (tx) => {
          const [claim] = await tx.select({ id: aiRequests.id }).from(aiRequests)
            .where(and(where, eq(aiRequests.status, 'admitting'))).for('update');
          if (!claim) throw new Error('Workspace admission claim is unavailable.');
          const hold = await runWithRequestDatabaseContext(tx, () =>
            admitAiCommercialRequest({ tenantId, projectId, requestId, idempotencyKey, reservedCredits: reserved }));
          await tx.update(aiRequests).set({ status: 'authorized', providerCostMetadata: metadata({
            creditReservationId: hold.creditReservation.id,
            budgetReservationIds: hold.budgetReservations.map(({ id }) => id),
          }) }).where(where);
          return hold;
        });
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
          errorCode: 'workspace_capability_admission_failed' }).where(and(where, eq(aiRequests.status, 'admitting')));
        throw error;
      }
    });
    return {
      beginDispatch: () => withRequestDatabase(async () => {
        await config.authorize?.();
        await db.transaction(async (tx) => {
          const [claim] = await tx.update(aiRequests).set({ providerCostMetadata: metadata({ dispatchStarted: true }) })
            .where(and(where, eq(aiRequests.status, 'authorized'),
              sql`${aiRequests.providerCostMetadata}->'dispatchStarted' = 'false'::jsonb`))
            .returning({ id: aiRequests.id });
          if (!claim) throw new Error('Workspace dispatch claim is unavailable.');
          await claimScopedDispatch(tx, { tenantId, product: 'ai-workspace' });
        });
      }),
      complete: ({ receipt: value }) => withRequestDatabase(async () => {
        const receipt = normalizeCapabilityReceipt(value);
        assertCapabilityReceiptIdentity(price, receipt);
        await db.update(aiRequests).set({ status: 'reconciliation_required', providerCostMetadata: metadata({ receipt }) }).where(where);
        const { inputTokens, cachedInputTokens, outputTokens, actualCredits, providerCostUsdMicros } =
          measureWorkspaceCapability(price, receipt, inputBound, speechMeter);
        await db.transaction(async (tx) => {
          const [claim] = await tx.select({ status: aiRequests.status, settledCredits: aiRequests.settledCredits })
            .from(aiRequests).where(where).for('update');
          if (claim?.status === 'completed' && claim.settledCredits === actualCredits) return;
          if (claim?.status !== 'reconciliation_required') throw new Error('Workspace settlement claim is unavailable.');
          await runWithRequestDatabaseContext(tx, () => settleAiCommercialRequest({ admission: held, actualCredits }));
          await tx.update(aiRequests).set({
            inputTokens, cachedInputTokens, outputTokens, status: 'completed', settledCredits: actualCredits,
            completedAt: new Date(), errorCode: null, providerCostMetadata: metadata({
              providerCostUsdMicros: providerCostUsdMicros.toString(), actualCredits: actualCredits.toString(),
            }),
          }).where(where);
        });
      }),
      reconcile: ({ dispatched }) => withRequestDatabase(async () => {
        if (!dispatched) {
          await releaseAiCommercialRequest({ admission: held, reason: 'workspace_capability_not_dispatched' });
          await db.update(aiRequests).set({ status: 'released', completedAt: new Date() })
            .where(and(where, eq(aiRequests.status, 'authorized')));
          return;
        }
        await db.update(aiRequests).set({ status: 'reconciliation_required', errorCode: 'workspace_capability_unknown' })
          .where(and(where, eq(aiRequests.status, 'authorized')));
      }),
    };
  };
}

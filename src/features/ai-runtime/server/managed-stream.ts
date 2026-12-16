import { and, eq, sql } from 'drizzle-orm';

import { db } from '@/shared/db/cloudflare';
import { withRequestDatabase } from '@/shared/db/request';
import { aiRequests, projects } from '@/shared/db/schema';
import { hasEnterpriseAiAccess } from './access';
import {
  admitAiCommercialRequest,
  releaseAiCommercialRequest,
  settleAiCommercialRequest,
} from './commercial-admission';
import { conservativeInputTokenUpperBound } from './commercial-estimation';
import { getEnterpriseAiRuntimePolicy } from './commercial-policy';
import { calculateAiCredits, estimateAiReservationCredits, resolveActiveAiRateCard } from './commercial-rates';
import { assertEnterpriseAiManagedCostEnvelope } from './enterprise-cost-envelope';
import { resolveAiModelRoute } from './model-routing';
import { resolveSystemAiProviderConnection } from './provider-connections';
import { calculateProviderCostUsdMicros, getManagedAiCostRate, getManagedAiCostRateForModel } from './provider-cost';
import { streamAdmittedCentralStep } from '../providers/central-stream';
import type { CentralAiStreamRequest } from '../providers/sdk-stream';

type ManagedRequest = Omit<CentralAiStreamRequest, 'model' | 'nativeSearch'> & {
  modelAlias: string;
  maxOutputTokens: number;
};

/** The server caller must authorize the actor's project access before selecting a run and step. */
export async function openEnterpriseManagedStep(input: {
  tenantId: string;
  projectId: string;
  runId: string;
  step: number;
  request: ManagedRequest;
}) {
  const { tenantId, projectId, runId, step } = input;
  input.request.signal.throwIfAborted();
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(runId)) throw new Error('Invalid AI run ID.');
  const scope = { tenantId, projectId, runId, step };

  const { resolved, rate, providerRate, policy, dispatch } = await withRequestDatabase(async () => {
    const policy = await getEnterpriseAiRuntimePolicy();
    if (!policy.customerInferenceEnabled || !(await hasEnterpriseAiAccess(tenantId))) {
      throw new Error('Managed Enterprise AI streaming is unavailable.');
    }
    const project = await db.query.projects.findFirst({
      where: and(eq(projects.id, projectId), eq(projects.tenantId, tenantId)),
      columns: { id: true },
    });
    if (!project) throw new Error('Project is outside the tenant scope.');
    const resolved = await resolveAiModelRoute({ tenantId, projectId, requestedModel: input.request.modelAlias });
    const providerKey = resolved?.model.providerKey;
    if (!resolved || (providerKey !== 'openai' && providerKey !== 'azure-openai')) {
      throw new Error('Selected model does not support managed streaming.');
    }
    if (input.request.tools?.length && !resolved.model.capabilities.tools) {
      throw new Error('Selected model does not support tools.');
    }
    const rate = await resolveActiveAiRateCard(resolved.model.id);
    const providerRate =
      getManagedAiCostRate(resolved.model.nativeModel) ??
      getManagedAiCostRateForModel({
        nativeModel: resolved.model.nativeModel,
        providerCostMetadata: resolved.model.providerCostMetadata,
      });
    if (!rate || !providerRate) throw new Error('Selected model is missing verified pricing.');
    const { adapter, connection } = await resolveSystemAiProviderConnection({ mode: 'platform', providerKey });
    if (!adapter.streamStep) throw new Error('Selected connection does not support streaming.');
    if (providerKey === 'azure-openai' && connection.metadata?.deployment !== resolved.model.nativeModel) {
      throw new Error('Azure deployment does not match the priced model route.');
    }
    return { resolved, rate, providerRate, policy, dispatch: adapter.streamStep };
  });

  // Capture the exact messages and declarations used to estimate this step.
  const snapshot = structuredClone({
    system: input.request.system,
    messages: input.request.messages,
    tools: input.request.tools,
  });
  const request: CentralAiStreamRequest = {
    ...snapshot,
    model: resolved.model.nativeModel,
    maxOutputTokens: input.request.maxOutputTokens,
    signal: input.request.signal,
  };
  const maxOutput = input.request.maxOutputTokens;
  const rawBytes = new TextEncoder().encode(JSON.stringify(snapshot)).byteLength;
  const modelMax = resolved.model.limits.maxOutputTokens;
  if (
    !Number.isInteger(maxOutput) ||
    maxOutput < 1 ||
    maxOutput > Math.min(8192, policy.maxOutputTokens) ||
    (typeof modelMax === 'number' && maxOutput > modelMax) ||
    rawBytes > policy.maxRequestBytes ||
    snapshot.messages.length < 1 ||
    snapshot.messages.length > policy.maxMessages ||
    (snapshot.tools?.length ?? 0) > Math.min(policy.maxTools, 16)
  ) {
    throw new Error('Managed AI request exceeds its limits.');
  }
  const inputBound = conservativeInputTokenUpperBound(rawBytes);
  const reservedCredits = estimateAiReservationCredits({
    rate,
    inputTokenUpperBound: inputBound,
    maxOutputTokens: BigInt(maxOutput),
  });
  const costOf = (inputTokens: bigint, outputTokens: bigint) =>
    calculateProviderCostUsdMicros({
      rate: providerRate,
      inputTokens,
      outputTokens,
      cachedInputTokens: 0n,
    });
  const reservedCost = costOf(inputBound, BigInt(maxOutput));
  const requestId = crypto.randomUUID();
  const idempotencyKey = `stream:${projectId}:${runId}:${step}`;
  const where = and(eq(aiRequests.id, requestId), eq(aiRequests.tenantId, tenantId));
  return streamAdmittedCentralStep({
    scope,
    request,
    dispatch,
    admit: () =>
      withRequestDatabase(async () => {
        const now = new Date();
        const [claim] = await db
          .insert(aiRequests)
          .values({
            id: requestId,
            tenantId,
            projectId,
            idempotencyKey,
            modelAlias: resolved.alias.alias,
            providerKey: resolved.model.providerKey,
            nativeModel: resolved.model.nativeModel,
            rateCardId: rate.id,
            rateCardVersion: rate.version,
            reservedCredits,
            status: 'admitting',
            providerCostMetadata: {
              runId,
              step,
              inputTokenUpperBound: inputBound.toString(),
              effectiveMaxOutput: maxOutput,
            },
            startedAt: now,
          })
          .onConflictDoNothing({ target: [aiRequests.tenantId, aiRequests.idempotencyKey] })
          .returning({ id: aiRequests.id });
        if (!claim) throw new Error('Managed AI step was already claimed.');
        let admission: Awaited<ReturnType<typeof admitAiCommercialRequest>> | undefined;
        try {
          admission = await admitAiCommercialRequest({
            tenantId,
            projectId,
            requestId,
            idempotencyKey,
            reservedCredits,
            expiresAt: new Date(now.getTime() + Math.min(600, Math.max(120, policy.reservationTtlSeconds)) * 1000),
            now,
          });
          const envelope = await assertEnterpriseAiManagedCostEnvelope({
            tenantId,
            requestId,
            estimatedAdditionalCostUsdMicros: reservedCost,
            now,
          });
          if (!envelope.applicable) throw new Error('An active Enterprise provider cost envelope is required.');
          const [authorized] = await db
            .update(aiRequests)
            .set({
              status: 'authorized',
              providerCostMetadata: sql`${aiRequests.providerCostMetadata} || ${JSON.stringify({
                creditReservationId: admission.creditReservation.id,
                budgetReservationIds: admission.budgetReservations.map((reservation) => reservation.id),
              })}::jsonb`,
            })
            .where(and(where, eq(aiRequests.status, 'admitting')))
            .returning({ id: aiRequests.id });
          if (!authorized) throw new Error('Managed AI step authorization could not be recorded.');
        } catch (error) {
          let reconciliationRequired = true;
          if (admission) {
            try {
              await releaseAiCommercialRequest({ admission, reason: 'stream_admission_failed' });
              reconciliationRequired = false;
            } catch {
              // A partial release must be reconciled before the claim can be retired.
            }
          }
          await db
            .update(aiRequests)
            .set({
              status: reconciliationRequired ? 'reconciliation_required' : 'admission_denied',
              errorCode: 'stream_admission_failed',
              completedAt: new Date(),
            })
            .where(where);
          throw error;
        }
        const held = admission;
        return {
          settle: ({ inputTokens, outputTokens }) =>
            withRequestDatabase(async () => {
              const used = { inputTokens: BigInt(inputTokens), outputTokens: BigInt(outputTokens) };
              const actualCredits = calculateAiCredits({ ...used, cachedInputTokens: 0n, rate });
              await db
                .update(aiRequests)
                .set({
                  ...used,
                  status: 'reconciliation_required',
                  providerCostMetadata: sql`${aiRequests.providerCostMetadata} || ${JSON.stringify({
                    providerCostUsdMicros: costOf(used.inputTokens, used.outputTokens).toString(),
                    actualCredits: actualCredits.toString(),
                  })}::jsonb`,
                })
                .where(where);
              if (used.inputTokens > inputBound || used.outputTokens > BigInt(maxOutput)) {
                throw new Error('Provider usage exceeded the admitted step limits.');
              }
              await settleAiCommercialRequest({ admission: held, actualCredits });
              await db
                .update(aiRequests)
                .set({
                  status: 'completed',
                  settledCredits: actualCredits,
                  completedAt: new Date(),
                })
                .where(where);
            }),
          reconcile: (reason) =>
            withRequestDatabase(async () => {
              await db
                .update(aiRequests)
                .set({
                  status: 'reconciliation_required',
                  errorCode: reason,
                  completedAt: new Date(),
                })
                .where(and(where, eq(aiRequests.status, 'authorized')));
              if (reason === 'settlement_failed') {
                await db
                  .update(aiRequests)
                  .set({ errorCode: reason, completedAt: new Date() })
                  .where(and(where, eq(aiRequests.status, 'reconciliation_required')));
              }
            }),
        };
      }),
  });
}

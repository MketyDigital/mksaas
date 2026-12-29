import { createHash } from 'node:crypto';
import { z } from 'zod';

import type { Database } from '@/shared/db';

import { resolveWorkspaceFoundryConnection } from './provider-connections';
import { createWorkspaceCapabilityAdmission } from './workspace-capability-admission';
import { readMeteredChatSettings } from './workspace-metered-chat';
import { streamWorkspaceReadOnlyConversation } from './workspace-read-only-tools';
import type { CapabilityReceipt, CapabilityRoute, SharedCapabilityRequest } from '../providers/capability-contracts';
import type { CentralAiStreamRequest } from '../providers/sdk-stream';

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const evidenceSchema = z.object({
  usage: z.object({
    inputTokens: count, outputTokens: count,
    raw: z.object({
      input_tokens: count, output_tokens: count,
      input_tokens_details: z.object({ cached_tokens: count, cache_write_tokens: count.nullish() }),
      total_tokens: count.optional(),
    }),
  }),
  providerMetadata: z.object({ azure: z.object({ responseId: z.string().min(1).max(200) }) }),
});

/** Only authoritative Azure Responses counters qualify. The SDK may normalize
 * absent counts to zero and may synthesize response.id; neither is evidence.
 */
export function mapWorkspaceSdkReceipt(route: CapabilityRoute, value: unknown): CapabilityReceipt {
  const identity = { routeId: route.id, provider: route.provider, deployment: route.deployment, version: route.version };
  const parsed = evidenceSchema.safeParse(value);
  if (!parsed.success) return { ...identity, usage: { status: 'unknown' } };
  const { usage, providerMetadata } = parsed.data;
  const raw = usage.raw;
  const cached = raw.input_tokens_details.cached_tokens;
  if (usage.inputTokens !== raw.input_tokens || usage.outputTokens !== raw.output_tokens ||
    cached > raw.input_tokens || (raw.input_tokens_details.cache_write_tokens ?? 0) !== 0 ||
    (raw.total_tokens !== undefined && BigInt(raw.total_tokens) !== BigInt(raw.input_tokens) + BigInt(raw.output_tokens))) {
    return { ...identity, usage: { status: 'unknown' } };
  }
  return { ...identity, providerRequestId: providerMetadata.azure.responseId, usage: { status: 'reported', units: [
    { meter: 'input-tokens', quantity: String(raw.input_tokens - cached) },
    { meter: 'cached-input-tokens', quantity: String(cached) },
    { meter: 'output-tokens', quantity: String(raw.output_tokens) },
  ] } };
}

type StepScope = { tenantId: string; projectId: string; runId: string; step: number };

/** Concrete server-only SDK route + existing durable Workspace admission.
 * No endpoint yet; a trusted caller must own the request database throughout
 * iteration and supply current actor/project/entitlement authorization.
 */
export async function* streamMeteredWorkspaceTools(input: {
  database: Database; tenantId: string; projectId: string; operationKey: string;
  system: string; messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  signal: AbortSignal; authorize(): Promise<void>;
}) {
  const settings = readMeteredChatSettings();
  if (!settings || process.env.MKETY_WORKSPACE_METERED_TOOLS_ENABLED !== 'true' ||
    !/^[a-zA-Z0-9_-]{8,100}$/.test(input.operationKey)) throw new Error('Workspace metered tools unavailable.');
  input.signal.throwIfAborted();
  await input.authorize();
  const connection = await resolveWorkspaceFoundryConnection();
  if (connection.id !== settings.connectionId || connection.deployment !== settings.deployment) {
    throw new Error('Workspace tool route does not match approved pricing.');
  }
  const route: CapabilityRoute = { id: connection.id, provider: 'azure-openai', deployment: settings.deployment,
    version: settings.version, capability: 'language', allowedProducts: ['ai-workspace'],
    enabled: true, billingClass: 'azure-direct', nativeSearch: false };
  const [{ createAzure }, { streamCentralSdkStep }] = await Promise.all([import('@ai-sdk/azure'), import('../providers/sdk-stream')]);
  const sdk = createAzure({ apiKey: connection.apiKey, baseURL: `https://${connection.resource}.openai.azure.com/openai/v1` });
  const model = sdk.responses(route.deployment);
  const authorize = async () => {
    input.signal.throwIfAborted();
    if (process.env.MKETY_WORKSPACE_METERED_TOOLS_ENABLED !== 'true' ||
      JSON.stringify(readMeteredChatSettings()) !== JSON.stringify(settings)) throw new Error('Workspace tool policy changed.');
    await input.authorize();
  };
  const admit = createWorkspaceCapabilityAdmission({ tenantId: input.tenantId, projectId: input.projectId,
    routeId: route.id, tariff: settings, authorize });
  type Lease = Awaited<ReturnType<typeof admit>>;
  const leases = new WeakMap<CentralAiStreamRequest, { lease: Lease; dispatched: boolean; receipt?: CapabilityReceipt }>();
  const scope = { tenantId: input.tenantId, projectId: input.projectId, runId: input.operationKey, step: 1 };
  const productScope = { product: 'ai-workspace' as const, tenantId: input.tenantId, projectId: input.projectId };
  yield* streamWorkspaceReadOnlyConversation({
    database: input.database, scope, authorize, request: {
      model: route.deployment, system: input.system, messages: input.messages, signal: input.signal, maxOutputTokens: 1200,
    },
    async admit(step: StepScope, request) {
      if (step.tenantId !== scope.tenantId || step.projectId !== scope.projectId || step.runId !== scope.runId ||
        ![1, 2].includes(step.step) || request.model !== route.deployment || request.nativeSearch) {
        throw new Error('Workspace tool step unavailable.');
      }
      // First step shares the ordinary metered-chat claim identity: changing
      // mode cannot redispatch the same user operation. Step two is internal.
      const idempotencyKey = step.step === 1 ? scope.runId : 'tool-continuation:' +
        createHash('sha256').update(JSON.stringify([scope.projectId, scope.runId])).digest('hex');
      // Billing representation only: reserve against all typed messages, tool
      // declarations and instructions, not just the original user prompt.
      const payload = JSON.stringify({ system: request.system, messages: request.messages, tools: request.tools ?? [] });
      const work: SharedCapabilityRequest = { capability: 'language', scope: { ...productScope, idempotencyKey },
        messages: [{ role: 'user', content: payload }], maxOutputTokens: request.maxOutputTokens ?? 1200, search: 'off' };
      const lease = await admit(work, { route });
      const state: { lease: Lease; dispatched: boolean; receipt?: CapabilityReceipt } = { lease, dispatched: false };
      leases.set(request, state);
      return {
        async settle() {
          const receipt = state.receipt ?? mapWorkspaceSdkReceipt(route, undefined);
          // Existing settlement records the evidence before validating it.
          // No text/tool payload is stored in the commercial receipt.
          await lease.complete({ output: { capability: 'language', text: '', citations: [] }, receipt });
        },
        async reconcile() { await lease.reconcile({ dispatched: state.dispatched, receipt: state.receipt }); },
      };
    },
    async *dispatch(request) {
      const state = leases.get(request);
      if (!state) throw new Error('Workspace tool step has no admission.');
      await authorize();
      const current = await resolveWorkspaceFoundryConnection();
      if (current.id !== connection.id || current.resource !== connection.resource ||
        current.deployment !== connection.deployment || current.apiKey !== connection.apiKey) throw new Error('Workspace tool connection changed.');
      await state.lease.beginDispatch?.();
      request.signal.throwIfAborted();
      state.dispatched = true;
      yield* streamCentralSdkStep(model, request, undefined, {
        statelessAzure: true, onStepEvidence(evidence) { state.receipt = mapWorkspaceSdkReceipt(route, evidence); },
      });
    },
  });
}

import type { CentralAiStreamEvent, CentralAiStreamRequest } from './sdk-stream';
import { resolveByokProviderConnection } from '../server/provider-connections';

interface CentralByokStreamInput extends CentralAiStreamRequest {
  tenantId: string;
  projectId?: string | null;
  providerConnectionId: string;
}

/** Server-only entry point for a single, tenant-authorized BYOK model step. */
export async function openCentralByokStep(
  input: CentralByokStreamInput,
): Promise<AsyncGenerator<CentralAiStreamEvent>> {
  input.signal.throwIfAborted();
  if (!input.providerConnectionId.trim() || !input.model.trim()) {
    throw new Error('An explicit AI provider connection and model are required.');
  }
  const { adapter, connection } = await resolveByokProviderConnection({
    tenantId: input.tenantId,
    projectId: input.projectId,
    connectionId: input.providerConnectionId,
  });
  if (!adapter.streamStep) throw new Error('The selected BYOK provider does not support streaming.');
  if (input.nativeSearch && connection.metadata?.nativeSearch !== true) {
    throw new Error('Native search has not been enabled for the selected BYOK connection.');
  }
  return adapter.streamStep({
    model: input.model,
    system: input.system,
    messages: input.messages,
    signal: input.signal,
    nativeSearch: input.nativeSearch,
    maxOutputTokens: input.maxOutputTokens,
    tools: input.tools,
  });
}

type Finished = Extract<CentralAiStreamEvent, { type: 'finished' }>;

export interface ManagedStreamStepAdmission {
  /** Settle measured usage using the rate card pinned at admission. */
  settle(usage: { inputTokens: number; outputTokens: number }): Promise<void>;
  /** Preserve the existing reservation for durable reconciliation. */
  reconcile(reason: 'usage_unknown' | 'stream_interrupted' | 'settlement_failed'): Promise<void>;
}

type ManagedStepScope = {
  tenantId: string;
  projectId: string;
  runId: string;
  step: number;
};

/**
 * Server-owned commercial boundary. The admission implementation must atomically
 * claim the scope/run/step once and reserve credits, budgets and provider cost
 * before returning a lease bound to the selected route and token ceiling.
 */
export async function* streamAdmittedCentralStep(input: {
  scope: ManagedStepScope;
  request: CentralAiStreamRequest;
  admit(scope: ManagedStepScope, request: CentralAiStreamRequest): Promise<ManagedStreamStepAdmission>;
  dispatch(request: CentralAiStreamRequest): AsyncIterable<CentralAiStreamEvent>;
}): AsyncGenerator<CentralAiStreamEvent> {
  const { scope, request } = input;
  request.signal.throwIfAborted();
  if (
    !scope.tenantId ||
    !scope.projectId ||
    !scope.runId ||
    !Number.isInteger(scope.step) ||
    scope.step < 1 ||
    scope.step > 20
  ) {
    throw new Error('Managed AI step scope is invalid.');
  }
  const admission = await input.admit(scope, request);
  let completed = false;
  let reason: Parameters<ManagedStreamStepAdmission['reconcile']>[0] = 'stream_interrupted';
  const proposals: Extract<CentralAiStreamEvent, { type: 'tool-call' }>[] = [];
  try {
    request.signal.throwIfAborted();
    for await (const event of input.dispatch(request)) {
      request.signal.throwIfAborted();
      if (event.type === 'tool-call') {
        if (proposals.length >= 16) throw new Error('Too many tool proposals.');
        proposals.push(event);
        continue;
      }
      if (event.type !== 'finished') {
        yield event;
        continue;
      }
      const usage = measuredUsage(event);
      if (!usage) {
        reason = 'usage_unknown';
        throw new Error('AI usage requires reconciliation.');
      }
      reason = 'settlement_failed';
      await admission.settle(usage);
      completed = true;
      for (const proposal of proposals) yield proposal;
      yield event;
      return;
    }
    throw new Error('AI provider stream ended without a completion receipt.');
  } finally {
    if (!completed) await admission.reconcile(reason);
  }
}

function measuredUsage(event: Finished) {
  const { inputTokens, outputTokens } = event;
  if (
    typeof inputTokens !== 'number' ||
    typeof outputTokens !== 'number' ||
    !Number.isSafeInteger(inputTokens) ||
    !Number.isSafeInteger(outputTokens) ||
    inputTokens < 0 ||
    outputTokens < 0
  )
    return null;
  return { inputTokens, outputTokens };
}

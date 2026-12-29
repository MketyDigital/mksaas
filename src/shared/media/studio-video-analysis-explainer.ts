import { z } from 'zod';

import type { createStudioCapabilityRuntime } from '@/features/ai-runtime/server/studio-capability-runtime';

import type { buildVideoExplanationMessages } from './indexed-video-evidence';
import type { VideoIndexScope } from './video-index-lifecycle';

type Runtime = ReturnType<typeof createStudioCapabilityRuntime>;
type Messages = ReturnType<typeof buildVideoExplanationMessages>;
const operationKey = z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/);

/** Adapt trusted, bounded Indexer evidence to the existing central, separately
 * metered Studio language runtime. Contract and project scopes come from the
 * server-resolved index scope; the provider is selected by the runtime.
 */
export function createStudioVideoAnalysisExplainer(input: {
  runtime: Runtime;
  engagementId: string;
}) {
  const engagementId = z.uuid().parse(input.engagementId);
  return async (command: {
    scope: VideoIndexScope;
    messages: Messages;
    operationKey: string;
  }, signal: AbortSignal) => {
    if (command.scope.product !== 'studio') throw new Error('Studio analysis scope unavailable.');
    const key = operationKey.parse(command.operationKey);
    signal.throwIfAborted();
    const result = await input.runtime({
      contractId: command.scope.contractId,
      engagementId,
      scope: {
        product: 'studio',
        tenantId: command.scope.tenantId,
        projectId: command.scope.projectId,
      },
      request: {
        capability: 'language',
        scope: {
          product: 'studio',
          tenantId: command.scope.tenantId,
          projectId: command.scope.projectId,
          idempotencyKey: key,
        },
        messages: command.messages,
        maxOutputTokens: 1600,
        search: 'off',
      },
      signal,
    });
    signal.throwIfAborted();
    if (result.output.capability !== 'language') throw new Error('Studio explanation capability unavailable.');
    return { text: result.output.text, citations: result.output.citations };
  };
}

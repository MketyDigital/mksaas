import { z } from 'zod';

import type { SourceCitation } from '@/features/ai-runtime/providers/capability-contracts';

import { buildVideoExplanationMessages, validateIndexedVideoEvidence } from './indexed-video-evidence';
import { videoIndexScopeSchema, type VideoIndexScope } from './video-index-lifecycle';

const questionSchema = z.string().trim().min(1).max(2000);
const citationSchema = z.strictObject({
  url: z.string().url().max(2048).refine((value) => {
    const parsed = new URL(value);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password;
  }),
  title: z.string().trim().min(1).max(500).optional(),
});
const explanationSchema = z.strictObject({
  text: z.string().trim().min(1).max(12000),
  citations: z.array(citationSchema).max(32),
});
type Evidence = ReturnType<typeof validateIndexedVideoEvidence>;
export type VideoAnalysisAdvance =
  | { state: 'dispatching' | 'pending' | 'failed' | 'reconcile' }
  | { state: 'completed'; evidence: Evidence };
export type VideoAnalysisFlowResult =
  | { state: 'dispatching' | 'pending' | 'failed' | 'reconcile' }
  | { state: 'completed'; answer: string; citations: SourceCitation[];
      source: { artifactId: string; revisionId: string; sha256: string; version: string; durationMs: number } };

/** Provider-independent on-demand analysis orchestration. Build `advance`
 * with server-derived artifact/contract scope and the durable index store.
 * Route `explain` through the separately metered central language capability.
 */
export function createVideoAnalysisFlow(dependencies: {
  advance(scope: VideoIndexScope, signal: AbortSignal): Promise<VideoAnalysisAdvance>;
  explain(input: {
    scope: VideoIndexScope;
    messages: ReturnType<typeof buildVideoExplanationMessages>;
  }, signal: AbortSignal): Promise<unknown>;
}) {
  return async (rawScope: unknown, rawQuestion: unknown, signal: AbortSignal): Promise<VideoAnalysisFlowResult> => {
    const scope = videoIndexScopeSchema.parse(rawScope);
    const question = questionSchema.parse(rawQuestion);
    signal.throwIfAborted();

    const indexed = await dependencies.advance(scope, signal);
    if (indexed.state !== 'completed') return { state: indexed.state };

    const evidence = validateIndexedVideoEvidence(indexed.evidence, scope.sourceSha256);
    const messages = buildVideoExplanationMessages(evidence, scope.sourceSha256, question);
    signal.throwIfAborted();
    const explanation = explanationSchema.parse(await dependencies.explain({ scope, messages }, signal));
    signal.throwIfAborted();
    return {
      state: 'completed',
      answer: explanation.text,
      citations: explanation.citations,
      source: {
        artifactId: scope.artifactId,
        revisionId: scope.revisionId,
        sha256: evidence.sourceSha256,
        version: evidence.version,
        durationMs: evidence.sourceDurationMs,
      },
    };
  };
}

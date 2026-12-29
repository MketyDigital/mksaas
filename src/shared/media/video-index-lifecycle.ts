import { z } from 'zod';

import { validateIndexedVideoEvidence } from './indexed-video-evidence';

export const videoIndexScopeSchema = z.strictObject({ product: z.enum(['studio','factsport-tv']), tenantId: z.uuid(), projectId: z.uuid(), contractId: z.uuid(),
  artifactId: z.uuid(), revisionId: z.uuid(), rightsDecisionId: z.uuid(), sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
  sourceDurationMs: z.number().int().positive().max(1800000), preset: z.enum(['standard-video','standard-audio']),
  version: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/) });
export type VideoIndexScope = z.infer<typeof videoIndexScopeSchema>;
type Evidence = ReturnType<typeof validateIndexedVideoEvidence>;
export type VideoIndexRecordState = { state: 'dispatching' | 'pending' | 'completed' | 'failed' | 'reconcile'; providerId?: string; evidence?: Evidence };
type Dependencies = {
  authorize(scope: VideoIndexScope): Promise<void>;
  read(key: string): Promise<VideoIndexRecordState | null>;
  /** Atomic durable claim; never return true twice for a key. */
  claim(key: string): Promise<boolean>;
  /** Compare-and-set, rejecting stale or mismatched provider IDs. */
  transition(key: string, expected: VideoIndexRecordState, next: VideoIndexRecordState): Promise<void>;
  /** Must reserve authorized commercial usage before submission. */
  submit(scope: VideoIndexScope, key: string, signal: AbortSignal): Promise<string>;
  poll(scope: VideoIndexScope, providerId: string, signal: AbortSignal): Promise<{ state: 'pending' | 'failed' } | { state: 'completed'; evidence: unknown }>;
};
const providerIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
export async function indexCacheKey(raw: unknown) {
  const scope = videoIndexScopeSchema.parse(raw);
  const bytes = new TextEncoder().encode(JSON.stringify(scope));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
/** One on-demand lifecycle tick. No timer, background work, automatic
 * resubmission or provider choice. Ambiguous submission requires reconciliation.
 * Storage/transport/ledger must be durable trusted server implementations. */
export async function advanceVideoIndex(raw: unknown, deps: Dependencies, signal: AbortSignal) {
  const scope = videoIndexScopeSchema.parse(raw);
  const key = await indexCacheKey(scope);
  signal.throwIfAborted();
  await deps.authorize(scope);
  const current = await deps.read(key);
  if (!current) {
    if (!await deps.claim(key)) return { state: 'pending' as const };
    const dispatching = { state: 'dispatching' as const };
    let providerId: string;
    try {
      await deps.authorize(scope);
      signal.throwIfAborted();
      providerId = providerIdSchema.parse(await deps.submit(scope, key, signal));
    } catch {
      await deps.transition(key, dispatching, { state: 'reconcile' });
      return { state: 'reconcile' as const };
    }
    await deps.transition(key, dispatching, { state: 'pending', providerId });
    return { state: 'pending' as const };
  }
  if (current.state === 'completed') {
    const evidence = validateIndexedVideoEvidence(current.evidence, scope.sourceSha256);
    if (evidence.version !== scope.version || evidence.preset !== scope.preset || evidence.sourceDurationMs !== scope.sourceDurationMs) throw new Error('Indexed evidence scope mismatch.');
    await deps.authorize(scope);
    return { state: 'completed' as const, evidence };
  }
  if (current.state !== 'pending') return { state: current.state };
  const providerId = providerIdSchema.parse(current.providerId);
  const result = await deps.poll(scope, providerId, signal);
  await deps.authorize(scope);
  signal.throwIfAborted();
  if (result.state === 'pending') return { state: 'pending' as const };
  if (result.state === 'failed') {
    await deps.transition(key, current, { state: 'failed', providerId });
    return { state: 'failed' as const };
  }
  if (result.state !== 'completed') throw new Error('Unexpected index state.');
  const evidence = validateIndexedVideoEvidence(result.evidence, scope.sourceSha256);
  if (evidence.version !== scope.version || evidence.preset !== scope.preset || evidence.sourceDurationMs !== scope.sourceDurationMs) throw new Error('Indexed evidence scope mismatch.');
  await deps.transition(key, current, { state: 'completed', providerId, evidence });
  return { state: 'completed' as const, evidence };
}

import type { ArtifactScope } from './private-artifacts';

/** Use as the provider idempotency key when the service supports it. */
export function sharedJobAttemptKey(jobId: string, attempt: number): string {
  return `shared-job:${jobId}:${attempt}`;
}

/**
 * The adapter must query by the same attempt key used at dispatch and verify
 * provider scope. Only a verified terminal outcome with measured usage is
 * eligible to settle. Pending, missing and ambiguous results return null.
 */
export type JobProviderStatusLookup = (
  attempt: Readonly<ArtifactScope & {
    operation: string;
    providerKey: string;
    nativeModel: string;
    pricingVersion: string;
    attemptKey: string;
  }>,
  signal: AbortSignal,
) => Promise<{ status: 'completed' | 'failed'; actualCredits: bigint; providerCostUsdMicros: bigint } | null>;

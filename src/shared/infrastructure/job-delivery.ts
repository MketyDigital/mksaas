import type { ArtifactScope } from './private-artifacts';

/** Queue messages carry only a lookup key. PostgreSQL supplies scope and job data. */
export interface JobMessage {
  version: 1;
  jobId: string;
}

export interface JobDelivery {
  enqueue(message: JobMessage): Promise<void>;
}

export function parseJobMessage(value: unknown): JobMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid job message.');
  }
  const message = value as Record<string, unknown>;
  if (
    Object.keys(message).length !== 2 ||
    message.version !== 1 ||
    typeof message.jobId !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{0,127}$/.test(message.jobId)
  ) {
    throw new Error('Invalid job message.');
  }
  return { version: 1, jobId: message.jobId };
}

export interface JobAdmission {
  scope: ArtifactScope;
  operation: string;
  idempotencyKey: string;
  /** Digest of the canonical request, including immutable input references. */
  requestSha256: string;
}

export function compareJobAdmission(existing: JobAdmission, incoming: JobAdmission) {
  if (
    existing.scope.product !== incoming.scope.product ||
    existing.scope.tenantId !== incoming.scope.tenantId ||
    existing.scope.projectId !== incoming.scope.projectId ||
    existing.operation !== incoming.operation ||
    existing.idempotencyKey !== incoming.idempotencyKey
  )
    return 'distinct';
  return existing.requestSha256 === incoming.requestSha256 ? 'duplicate' : 'conflict';
}

export type JobState =
  | { status: 'queued'; attempts: number; availableAt: number }
  | { status: 'leased'; attempts: number; token: string; expiresAt: number }
  | { status: 'reconcile'; attempts: number; token?: string }
  | { status: 'completed' | 'failed'; attempts: number };

export function reconcileJobLease(state: Extract<JobState, { status: 'leased' }>): JobState {
  return { status: 'reconcile', attempts: state.attempts, token: state.token };
}

export interface LeasePolicy {
  maxAttempts: number;
  leaseMs: number;
  retryDelayMs: number;
}

function assertLeasePolicy(policy: LeasePolicy, now: number, token: string): void {
  if (
    !Number.isSafeInteger(now) ||
    now < 0 ||
    !token ||
    ![policy.maxAttempts, policy.leaseMs, policy.retryDelayMs].every(
      (value) => Number.isSafeInteger(value) && value > 0,
    ) ||
    !Number.isSafeInteger(now + Math.max(policy.leaseMs, policy.retryDelayMs))
  ) {
    throw new Error('Invalid job lease policy or clock.');
  }
}

/** Pure transition for an atomic PostgreSQL update. Null means ignore the delivery. */
export function claimJob(state: JobState, policy: LeasePolicy, now: number, token: string): JobState | null {
  assertLeasePolicy(policy, now, token);
  if (state.status === 'leased' && now >= state.expiresAt) {
    return reconcileJobLease(state);
  }
  if (state.status !== 'queued' || state.availableAt > now || state.attempts >= policy.maxAttempts) return null;
  return { status: 'leased', attempts: state.attempts + 1, token, expiresAt: now + policy.leaseMs };
}

export function settleJob(
  state: JobState,
  policy: LeasePolicy,
  now: number,
  token: string,
  result: 'completed' | 'failed' | 'not-dispatched' | 'unknown',
): JobState | null {
  assertLeasePolicy(policy, now, token);
  if (state.status !== 'leased' || state.token !== token || now >= state.expiresAt) return null;
  const { attempts } = state;
  switch (result) {
    case 'unknown':
      return reconcileJobLease(state);
    case 'not-dispatched':
      return attempts < policy.maxAttempts
        ? { status: 'queued', attempts, availableAt: now + policy.retryDelayMs }
        : { status: 'failed', attempts };
    default:
      return { status: result, attempts };
  }
}

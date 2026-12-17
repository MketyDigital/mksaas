import { parseJobMessage, type settleJob } from './job-delivery';
import { jobInputsDigest, jobInputsSchema, resolveJobInputs } from './job-inputs';
import type { createPostgresJobDelivery } from './postgres-job-delivery';
import type { PrivateArtifactIndex } from './private-artifact-content';
import type { PrivateArtifact } from './private-artifacts';

type Ledger = ReturnType<typeof createPostgresJobDelivery>;
type Repository = Pick<Ledger, 'claim' | 'settle'> & Partial<Pick<Ledger, 'reserveGpu' | 'finalizeReconciledJob'>>;
type ClaimedJob = NonNullable<Awaited<ReturnType<Repository['claim']>>>;
type Outcome = Parameters<typeof settleJob>[4];

export type JobHandler = (
  job: Readonly<ClaimedJob>,
  signal: AbortSignal,
  inputs: ReadonlyMap<string, PrivateArtifact>,
) => Promise<Outcome>;

type MeasuredOutcome = { status: 'completed' | 'failed'; actualCredits: bigint; providerCostUsdMicros?: bigint };
type PaidOutcome = MeasuredOutcome | { status: 'not-dispatched' | 'unknown' };

interface JobCreditHold {
  beginDispatch?(signal: AbortSignal): Promise<boolean>;
  settle(outcome: MeasuredOutcome): Promise<void>;
  release(): Promise<void>;
  reconcile(knownOutcome?: MeasuredOutcome): Promise<void>;
}

interface PaidJobHandler {
  accelerator?: 'a100' | 't4';
  reserve(
    job: Readonly<ClaimedJob>,
    inputs: ReadonlyMap<string, PrivateArtifact>,
    signal: AbortSignal,
  ): Promise<JobCreditHold | null>;
  execute(
    job: Readonly<ClaimedJob>,
    signal: AbortSignal,
    inputs: ReadonlyMap<string, PrivateArtifact>,
  ): Promise<PaidOutcome>;
}

export type JobHandlerRegistration = JobHandler | { accelerator: 'a100' | 't4'; execute: JobHandler } | PaidJobHandler;

async function runPaidJob(
  registration: PaidJobHandler,
  job: ClaimedJob,
  signal: AbortSignal,
  inputs: ReadonlyMap<string, PrivateArtifact>,
): Promise<Outcome> {
  signal.throwIfAborted();
  // The server reservation must be durable and scoped to this job and lease.
  const hold = await registration.reserve(job, inputs, signal);
  if (!hold) return 'not-dispatched';
  let knownOutcome: MeasuredOutcome | undefined;
  try {
    const ready = !signal.aborted && (!hold.beginDispatch || await hold.beginDispatch(signal));
    const result = !ready || signal.aborted
      ? { status: 'not-dispatched' as const }
      : await registration.execute(job, signal, inputs);
    if (result.status === 'not-dispatched') {
      await hold.release();
      return result.status;
    }
    if (
      (result.status === 'completed' || result.status === 'failed') &&
      typeof result.actualCredits === 'bigint' &&
      result.actualCredits >= 0n
    ) {
      knownOutcome = result;
      await hold.settle(result);
      return result.status;
    }
  } catch {
    // A failed settlement or ambiguous dispatch must retain the hold.
  }
  await hold.reconcile(knownOutcome);
  return 'unknown';
}

function decodeDelivery(message: unknown) {
  const value =
    typeof message === 'string' ? (JSON.parse(message.startsWith('{') ? message : atob(message)) as unknown) : message;
  const delivery = parseJobMessage(value);
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(delivery.jobId)) {
    throw new Error('Invalid job ID.');
  }
  return delivery;
}

/**
 * Call from a trusted queue trigger. A resolved invocation acknowledges its message.
 * A database failure rejects the invocation so the transport can redeliver it.
 * Handlers must honor cancellation and authorize/reserve external work before dispatch.
 */
export function createJobConsumer(
  repository: Repository,
  handlers: ReadonlyMap<string, JobHandlerRegistration>,
  index?: Pick<PrivateArtifactIndex, 'findReady'>,
) {
  return async function consume(message: unknown, signal: AbortSignal) {
    let delivery;
    try {
      if (typeof message === 'string' && message.length > 1024) throw new Error('Queue message is too large.');
      delivery = decodeDelivery(message);
    } catch {
      return 'invalid-message' as const;
    }

    signal.throwIfAborted();
    const claimStarted = performance.now();
    const job = await repository.claim(delivery);
    if (!job) return 'already-handled' as const;

    const registration = handlers.get(`${job.product}:${job.operation}`);
    let outcome: Outcome = 'unknown';
    const {
      id,
      state: { token, expiresAt },
    } = job;
    const remaining = expiresAt - job.transitionTimeMs - Math.ceil(performance.now() - claimStarted);
    if (registration && remaining > 0) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(remaining)]);
      if (deadline.aborted) {
        outcome = 'not-dispatched';
      } else {
        try {
          const inputs = new Map<string, PrivateArtifact>();
          let resolved: ReadonlyMap<string, PrivateArtifact> = inputs;
          if (job.inputs) {
            const manifest = jobInputsSchema.parse(job.inputs);
            if (!index || (await jobInputsDigest(manifest)) !== job.requestSha256) {
              throw new Error('Job input manifest cannot be verified.');
            }
            resolved = await resolveJobInputs(index, job, manifest, deadline);
          }
          deadline.throwIfAborted();
          let ready = true;
          const handler = typeof registration === 'function' ? registration : registration.execute;
          if (typeof registration !== 'function' && registration.accelerator) {
            const reservation = await repository.reserveGpu?.(id, token, registration.accelerator);
            ready = reservation === 'reserved';
            if (reservation === 'unavailable' || (ready && deadline.aborted)) {
              outcome = 'not-dispatched';
              ready = false;
            }
          }
          if (ready) {
            const result =
              typeof registration !== 'function' && 'reserve' in registration
                ? await runPaidJob(registration, job, deadline, resolved)
                : await handler(job, deadline, resolved);
            if (result === 'completed' || result === 'failed' || result === 'not-dispatched' || result === 'unknown')
              outcome = result;
          }
        } catch {
          // An exception cannot prove that the provider did not receive the work.
        }
      }
    }
    const updated = await repository.settle(id, token, outcome);
    if (!updated && (outcome === 'completed' || outcome === 'failed')) {
      const recovered = await repository.finalizeReconciledJob?.(job, id, token, outcome);
      if (recovered) return recovered.state.status;
    }
    return updated?.state.status ?? 'lease-no-longer-current';
  };
}

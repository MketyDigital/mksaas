/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { readFileSync } from 'node:fs';

import type { Database } from '@/shared/db';
import type { JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';

import {
  admitAiCommercialRequest,
  releaseAiCommercialRequest,
  settleAiCommercialRequest,
} from './commercial-admission';
import { assertEnterpriseAiManagedCostEnvelope } from './enterprise-cost-envelope';
import { createSharedJobCreditReservation, recoverSharedJobAccounting } from './shared-job-admission';

let mockDb: Database;
jest.mock('@/shared/db/cloudflare', () => ({
  get db() {
    return mockDb;
  },
}));
jest.mock('@/shared/db/request', () => ({ withRequestDatabase: (work: () => unknown) => work() }));
jest.mock('./enterprise-cost-envelope', () => ({ assertEnterpriseAiManagedCostEnvelope: jest.fn() }));
jest.mock('./commercial-admission', () => ({
  admitAiCommercialRequest: jest.fn(),
  settleAiCommercialRequest: jest.fn(),
  releaseAiCommercialRequest: jest.fn(),
}));

it('permits one commercial claim and records usage before attempting settlement', async () => {
  const pg = new PGlite();
  try {
    mockDb = drizzle(pg) as unknown as Database;
    await pg.exec(`
      CREATE SCHEMA saas_template;
      CREATE TABLE saas_template.shared_jobs (
        id uuid PRIMARY KEY, tenant_id uuid, project_id uuid, product text,
        operation text, idempotency_key text, request_sha256 text, inputs jsonb,
        state jsonb, delivery_at timestamptz, lease_until timestamptz
      );
      CREATE TABLE saas_template.ai_requests (
        id uuid PRIMARY KEY, tenant_id uuid, project_id uuid, idempotency_key text,
        model_alias text, provider_key text, native_model text, reserved_credits bigint,
        status text, started_at timestamptz, completed_at timestamptz,
        settled_credits bigint, provider_cost_metadata jsonb, api_key_id uuid,
        rate_card_id uuid, rate_card_version integer, input_tokens bigint,
        cached_input_tokens bigint, output_tokens bigint, error_code text,
        UNIQUE(tenant_id,idempotency_key)
      );
      CREATE TABLE saas_template.ai_credit_reservations (
        id uuid PRIMARY KEY, request_id uuid, tenant_id uuid, project_id uuid, idempotency_key text
      );
    `);
    await pg.exec(readFileSync('src/shared/db/migrations/0054_shared_gpu_slots.sql', 'utf8'));
    const job = {
      id: crypto.randomUUID(),
      tenantId: crypto.randomUUID(),
      projectId: crypto.randomUUID(),
      product: 'studio' as const,
      operation: 'render-v1',
      state: { status: 'leased' as const, token: crypto.randomUUID(), attempts: 1, expiresAt: Date.now() + 60_000 },
    };
    await pg.query(
      'INSERT INTO saas_template.shared_jobs (id,tenant_id,project_id,product,operation,state,lease_until) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [
        job.id,
        job.tenantId,
        job.projectId,
        job.product,
        job.operation,
        JSON.stringify(job.state),
        new Date(job.state.expiresAt),
      ],
    );
    const creditIds = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    jest.mocked(admitAiCommercialRequest).mockImplementation(async (input) => {
      const id = creditIds[jest.mocked(admitAiCommercialRequest).mock.calls.length - 1];
      await pg.query('INSERT INTO saas_template.ai_credit_reservations VALUES ($1,$2,$3,$4,$5)', [
        id, input.requestId, input.tenantId, input.projectId, input.idempotencyKey,
      ]);
      return { creditReservation: { id }, budgetReservations: [] } as never;
    });
    jest.mocked(settleAiCommercialRequest).mockRejectedValue(new Error('Settlement unavailable'));
    jest.mocked(assertEnterpriseAiManagedCostEnvelope).mockResolvedValue({ applicable: true } as never);
    const reserve = createSharedJobCreditReservation(async () => ({
      reservedCredits: 10n,
      estimatedProviderCostUsdMicros: 200n,
      providerKey: 'fixture',
      nativeModel: 'fixture',
      pricingVersion: 'v1',
    }));
    const args = [job, new Map(), new AbortController().signal] as unknown as Parameters<
      Extract<JobHandlerRegistration, { reserve: unknown }>['reserve']
    >;
    const hold = await reserve(...args);
    await expect(reserve(...args)).rejects.toThrow('already has a commercial claim');
    expect(admitAiCommercialRequest).toHaveBeenCalledTimes(1);
    expect(assertEnterpriseAiManagedCostEnvelope).toHaveBeenCalledWith(
      expect.objectContaining({ estimatedAdditionalCostUsdMicros: 200n }),
    );
    await expect(hold!.settle({ status: 'completed', actualCredits: 4n })).rejects.toThrow('provider cost requires reconciliation');
    expect(settleAiCommercialRequest).not.toHaveBeenCalled();
    await expect(hold!.settle({ status: 'completed', actualCredits: 4n, providerCostUsdMicros: 120n })).rejects.toThrow('Settlement unavailable');
    const { rows } = await pg.query('SELECT status, provider_cost_metadata FROM saas_template.ai_requests');
    expect(rows).toEqual([
      {
        status: 'reconciliation_required',
        provider_cost_metadata: expect.objectContaining({
          jobId: job.id,
          measuredCredits: '4',
          providerCostUsdMicros: '120',
          providerOutcome: 'completed',
          creditReservationId: creditIds[0],
        }),
      },
    ]);
    const deniedAttempt = { ...job, state: { ...job.state, attempts: 2, token: crypto.randomUUID() } };
    await pg.query('UPDATE saas_template.shared_jobs SET state = $1 WHERE id = $2', [
      JSON.stringify(deniedAttempt.state),
      job.id,
    ]);
    jest.mocked(assertEnterpriseAiManagedCostEnvelope).mockResolvedValueOnce({ applicable: false });
    await expect(reserve(deniedAttempt as (typeof args)[0], args[1], args[2])).resolves.toBeNull();
    expect(releaseAiCommercialRequest).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'shared_job_provider_cost_denied' }),
    );

    const lostAttempt = { ...job, state: { ...job.state, attempts: 3, token: crypto.randomUUID() } };
    await pg.query('UPDATE saas_template.shared_jobs SET state = $1 WHERE id = $2', [
      JSON.stringify(lostAttempt.state),
      job.id,
    ]);
    const lostHold = await reserve(lostAttempt as (typeof args)[0], args[1], args[2]);
    expect(lostHold).toBeTruthy();
    const policy = { maxAttempts: 5, leaseMs: 60_000, retryDelayMs: 1_000 };
    expect(await recoverSharedJobAccounting(policy)).toEqual({ expiredJobs: 0, accountingRequests: 0, finalizedJobs: 0 });
    await pg.query('UPDATE saas_template.shared_jobs SET state = $1, lease_until = $2 WHERE id = $3', [
      JSON.stringify({ ...lostAttempt.state, expiresAt: Date.now() - 1_000 }),
      new Date(Date.now() - 1_000),
      job.id,
    ]);
    expect(await recoverSharedJobAccounting(policy)).toEqual({ expiredJobs: 1, accountingRequests: 1, finalizedJobs: 0 });
    expect(await recoverSharedJobAccounting(policy)).toEqual({ expiredJobs: 0, accountingRequests: 0, finalizedJobs: 0 });
    const recovered = await pg.query(
      'SELECT status, error_code, provider_cost_metadata FROM saas_template.ai_requests WHERE idempotency_key = $1',
      [`shared-job:${job.id}:3`],
    );
    expect(recovered.rows).toEqual([
      {
        status: 'reconciliation_required',
        error_code: 'shared_job_outcome_unknown',
        provider_cost_metadata: expect.objectContaining({ jobId: job.id, creditReservationId: creditIds[2] }),
      },
    ]);
    expect(releaseAiCommercialRequest).toHaveBeenCalledTimes(1);
    await expect(lostHold!.settle({ status: 'failed', actualCredits: 3n, providerCostUsdMicros: 300n }))
      .rejects.toThrow('provider cost requires reconciliation');
    expect(await recoverSharedJobAccounting(policy)).toEqual({ expiredJobs: 0, accountingRequests: 0, finalizedJobs: 0 });
    expect(settleAiCommercialRequest).toHaveBeenCalledTimes(1);
    jest.mocked(settleAiCommercialRequest).mockReset().mockRejectedValueOnce(new Error('Credit settlement interrupted'));
    await expect(lostHold!.settle({ status: 'failed', actualCredits: 3n, providerCostUsdMicros: 100n }))
      .rejects.toThrow('Credit settlement interrupted');
    await pg.query('UPDATE saas_template.ai_credit_reservations SET project_id = $1 WHERE id = $2', [
      crypto.randomUUID(), creditIds[2],
    ]);
    expect(await recoverSharedJobAccounting(policy)).toEqual({ expiredJobs: 0, accountingRequests: 0, finalizedJobs: 0 });
    expect(settleAiCommercialRequest).toHaveBeenCalledTimes(1);
    await pg.query('UPDATE saas_template.ai_credit_reservations SET project_id = $1 WHERE id = $2', [
      job.projectId, creditIds[2],
    ]);
    jest.mocked(settleAiCommercialRequest).mockResolvedValueOnce(undefined as never);
    expect(await recoverSharedJobAccounting(policy)).toEqual({ expiredJobs: 0, accountingRequests: 0, finalizedJobs: 1 });
    expect(settleAiCommercialRequest).toHaveBeenLastCalledWith({
      admission: { tenantId: job.tenantId, idempotencyKey: `shared-job:${job.id}:3`, creditReservation: { id: creditIds[2] } },
      actualCredits: 3n,
    });
    expect(await recoverSharedJobAccounting(policy)).toEqual({ expiredJobs: 0, accountingRequests: 0, finalizedJobs: 0 });
    expect((await pg.query('SELECT state FROM saas_template.shared_jobs')).rows).toEqual([
      { state: { status: 'failed', attempts: 3 } },
    ]);
    expect((await pg.query(
      'SELECT status, error_code FROM saas_template.ai_requests ORDER BY idempotency_key',
    )).rows).toEqual([
      { status: 'reconciliation_required', error_code: null },
      { status: 'released', error_code: null },
      { status: 'completed', error_code: null },
    ]);
  } finally {
    await pg.close();
  }
});

/** @jest-environment node */
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';

import type { Database } from '@/shared/db';
import type { JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';

import {
  admitAiCommercialRequest,
  releaseAiCommercialRequest,
  settleAiCommercialRequest,
} from './commercial-admission';
import { assertEnterpriseAiManagedCostEnvelope } from './enterprise-cost-envelope';
import { createSharedJobCreditReservation } from './shared-job-admission';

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
    `);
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
    jest.mocked(admitAiCommercialRequest).mockResolvedValue({
      creditReservation: { id: 'fixture-credit' },
      budgetReservations: [],
    } as never);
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
    await expect(hold!.settle(4n)).rejects.toThrow('provider cost requires reconciliation');
    expect(settleAiCommercialRequest).not.toHaveBeenCalled();
    await expect(hold!.settle(4n, 120n)).rejects.toThrow('Settlement unavailable');
    const { rows } = await pg.query('SELECT status, provider_cost_metadata FROM saas_template.ai_requests');
    expect(rows).toEqual([
      {
        status: 'reconciliation_required',
        provider_cost_metadata: expect.objectContaining({
          jobId: job.id,
          measuredCredits: '4',
          providerCostUsdMicros: '120',
          creditReservationId: 'fixture-credit',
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
  } finally {
    await pg.close();
  }
});

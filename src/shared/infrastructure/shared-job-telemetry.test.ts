/** @jest-environment node */
import { sharedJobs } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { readSharedJobTelemetry } from './shared-job-telemetry';

it('reports bounded state counts with due and expired subsets, never returning payloads or scope identifiers', async () => {
  const fixture = await enterprisePostgres([sharedJobs]);
  try {
    const { database } = fixture;
    const base = { tenantId: crypto.randomUUID(), projectId: crypto.randomUUID(), product: 'studio' as const,
      operation: 'verify', requestSha256: 'a'.repeat(64) };
    const past = new Date('2020-01-01T00:00:00Z'), future = new Date('2099-01-01T00:00:00Z');
    await database.insert(sharedJobs).values([
      { ...base, idempotencyKey: 'due', state: { status: 'queued', attempts: 0, availableAt: past.getTime() }, deliveryAt: past },
      { ...base, idempotencyKey: 'future', state: { status: 'queued', attempts: 0, availableAt: future.getTime() }, deliveryAt: future },
      { ...base, idempotencyKey: 'expired', state: { status: 'leased', attempts: 1, token: 'private-token', expiresAt: past.getTime() }, leaseUntil: past },
      { ...base, idempotencyKey: 'reconcile', state: { status: 'reconcile', attempts: 1 } },
      { ...base, idempotencyKey: 'completed', state: { status: 'completed', attempts: 1 } },
      { ...base, product: 'ai-workspace', idempotencyKey: 'failed', state: { status: 'failed', attempts: 1 } },
    ]);
    const telemetry = await readSharedJobTelemetry(database);
    expect(telemetry).toHaveLength(2);
    expect(JSON.stringify(telemetry)).not.toContain('private-token');
    expect(JSON.stringify(telemetry)).not.toContain(base.tenantId);
    expect(JSON.stringify(telemetry)).not.toContain(base.projectId);
    expect(telemetry).toEqual(expect.arrayContaining([
      { product: 'studio', queued: '2', deliveryDue: '1', leased: '1', expiredLeases: '1', reconcile: '1', completed: '1', failed: '0', unknown: '0' },
      { product: 'ai-workspace', queued: '0', deliveryDue: '0', leased: '0', expiredLeases: '0', reconcile: '0', completed: '0', failed: '1', unknown: '0' },
    ]));
  } finally {
    await fixture.client.close();
  }
});

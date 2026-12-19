/** @jest-environment node */
import { eq } from 'drizzle-orm';
import { readFileSync } from 'node:fs';

import { aiRequests, sharedRuntimeControls } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createSharedRuntimeAlertReviews } from './shared-runtime-alert-reviews';

it('records only server-derived alert evidence once per policy version and leaves dispatch policy unchanged', async () => {
  const fixture = await enterprisePostgres();
  try {
    const { database, client } = fixture;
    await client.exec(readFileSync('src/shared/db/migrations/0065_shared_runtime_controls.sql', 'utf8'));
    const tenantId = crypto.randomUUID();
    const [control] = await database.insert(sharedRuntimeControls).values({ tenantId, product: 'ai-workspace',
      version: 1, alertUsdMicros: 10n, paused: false, changedAt: new Date() }).returning();
    // Upgrade a preexisting policy using the exact additive migration.
    await client.exec(readFileSync('src/shared/db/migrations/0066_shared_runtime_alert_reviews.sql', 'utf8'));
    expect(await database.select().from(sharedRuntimeControls)).toEqual([control]);
    const service = createSharedRuntimeAlertReviews(database);
    const command = { controlId: control.id, expectedVersion: 1, expectedStatus: 'threshold-reached' };
    await expect(service.review(command, 'ops')).rejects.toThrow('alert changed');
    await database.insert(aiRequests).values({ tenantId, modelAlias: 'workspace-capability', idempotencyKey: 'fixture',
      status: 'completed', providerCostMetadata: { meteringProduct: 'ai-workspace',
        reservedProviderCostUsdMicros: '20', providerCostUsdMicros: '12' } });
    await expect(service.review({ ...command, expectedVersion: 2 }, 'ops')).rejects.toThrow('policy changed');
    await expect(service.review(command, 'ops-first')).resolves.toEqual({ created: true });
    await expect(service.review(command, 'ops-second')).resolves.toEqual({ created: false });
    expect(await service.list()).toEqual([expect.objectContaining({ actor: 'ops-first', policyVersion: 1,
      evidence: { thresholdUsdMicros: '10', settledUsdMicros: '12', heldUsdMicros: '0', reviewRows: '0',
        basis: 'cumulative-ledger-estimate' } })]);
    expect(await database.select().from(sharedRuntimeControls)).toEqual([control]);

    // A new policy version can be reviewed independently; concurrent reviewers
    // must not overwrite the first immutable observation.
    await database.update(sharedRuntimeControls).set({ version: 2, alertUsdMicros: 13n })
      .where(eq(sharedRuntimeControls.id, control.id));
    await database.insert(aiRequests).values({ tenantId, modelAlias: 'workspace-capability', idempotencyKey: 'unknown',
      status: 'reconciliation_required', providerCostMetadata: { meteringProduct: 'ai-workspace' } });
    const next = { ...command, expectedVersion: 2, expectedStatus: 'review-required' };
    const results = await Promise.all([service.review(next, 'ops-third'), service.review(next, 'ops-fourth')]);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(await service.list()).toEqual(expect.arrayContaining([
      expect.objectContaining({ actor: 'ops-first', policyVersion: 1, status: 'threshold-reached' }),
      expect.objectContaining({ policyVersion: 2, status: 'review-required',
        evidence: { thresholdUsdMicros: '13', settledUsdMicros: '12', heldUsdMicros: '0', reviewRows: '1',
          basis: 'cumulative-ledger-estimate' } }),
    ]));
    expect(await service.list()).toHaveLength(2);
  } finally {
    await fixture.client.close();
  }
});

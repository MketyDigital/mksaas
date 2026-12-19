/** @jest-environment node */
import { aiRequests, sharedRuntimeAlertReviews, sharedRuntimeControls } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createSharedRuntimeAlertReviews } from './shared-runtime-alert-reviews';

it('records only server-derived alert evidence once per policy version and leaves dispatch policy unchanged', async () => {
  const fixture = await enterprisePostgres([sharedRuntimeControls, sharedRuntimeAlertReviews]);
  try {
    const { database } = fixture;
    const tenantId = crypto.randomUUID();
    const [control] = await database.insert(sharedRuntimeControls).values({ tenantId, product: 'ai-workspace',
      version: 1, alertUsdMicros: 10n, paused: false, changedAt: new Date() }).returning();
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
  } finally {
    await fixture.client.close();
  }
});

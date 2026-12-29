/** @jest-environment node */
import { aiRequests, productContracts, productContractUsage, productEngagements } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { formatProviderUsdMicros, readScopedCostAlerts, readSharedCapabilityCostOverview } from './shared-capability-cost-overview';

it('reports costs and unresolved evidence independently without imposing an admission limit', async () => {
  const fixture = await enterprisePostgres([productContractUsage]);
  try {
    const { database } = fixture;
    const workspace = { tenantId: crypto.randomUUID(), modelAlias: 'workspace-capability',
      providerKey: 'azure-openai', nativeModel: 'fixture', reservedCredits: 1n };
    const metadata = { meteringProduct: 'ai-workspace', reservedProviderCostUsdMicros: '60' };
    await database.insert(aiRequests).values([
      { ...workspace, idempotencyKey: 'old', status: 'reconciliation_required', startedAt: new Date('2025-01-01T00:00:00Z'),
        providerCostMetadata: metadata },
      { ...workspace, idempotencyKey: 'done', status: 'completed', providerCostMetadata: { ...metadata, providerCostUsdMicros: '20' } },
      { ...workspace, idempotencyKey: 'unknown', status: 'reconciliation_required', providerCostMetadata: { meteringProduct: 'ai-workspace' } },
      { ...workspace, idempotencyKey: 'released', status: 'released', providerCostMetadata: metadata },
      { ...workspace, idempotencyKey: 'unrelated', status: 'completed', providerCostMetadata: { providerCostUsdMicros: '999' } },
    ]);
    const studio = { contractId: crypto.randomUUID(), capability: 'image', reservedMinor: 1n };
    const priced = { ...studio, pricingSnapshot: { fixture: true }, reservedProviderCostUsdMicros: 60n };
    await database.insert(productContractUsage).values([
      { ...priced, requestKey: 'held' },
      { ...priced, requestKey: 'settled', status: 'settled', actualMinor: 1n, actualProviderCostUsdMicros: 30n },
      { ...priced, requestKey: 'released', status: 'released', actualMinor: 0n, actualProviderCostUsdMicros: 0n },
      { ...priced, requestKey: 'terminated', status: 'released', actualMinor: 0n, actualProviderCostUsdMicros: 7n },
      { ...studio, requestKey: 'missing', pricingSnapshot: { fixture: true } },
      { ...studio, requestKey: 'reuse:fixture', status: 'settled', actualMinor: 1n },
    ]);
    const result = await readSharedCapabilityCostOverview(database);
    expect(result).toEqual({
      workspace: { settledUsdMicros: '20', heldUsdMicros: '60', reviewRows: '1', unresolvedRows: '2' },
      studio: { settledUsdMicros: '37', heldUsdMicros: '60', reviewRows: '1', unresolvedRows: '2' },
    });
    expect(formatProviderUsdMicros('1234567')).toBe('$1.234567');
    expect(formatProviderUsdMicros('0')).toBe('$0.000000');
  } finally {
    await fixture.client.close();
  }
});

it('evaluates only configured tenant/product alerts without inventing unknown costs or including other products', async () => {
  const fixture = await enterprisePostgres([productEngagements, productContracts, productContractUsage]);
  try {
    const { database } = fixture;
    const tenantId = crypto.randomUUID(), otherId = crypto.randomUUID();
    const base = { tenantId, modelAlias: 'workspace-capability', status: 'completed' };
    const metadata = { meteringProduct: 'ai-workspace', reservedProviderCostUsdMicros: '60', providerCostUsdMicros: '40' };
    await database.insert(aiRequests).values([
      { ...base, idempotencyKey: 'settled', providerCostMetadata: metadata },
      { ...base, idempotencyKey: 'held', status: 'authorized', providerCostMetadata: { ...metadata, providerCostUsdMicros: undefined } },
      { ...base, idempotencyKey: 'missing', status: 'reconciliation_required', providerCostMetadata: { meteringProduct: 'ai-workspace' } },
      { ...base, tenantId: otherId, idempotencyKey: 'foreign', providerCostMetadata: { ...metadata, providerCostUsdMicros: '5000' } },
      { ...base, idempotencyKey: 'enterprise', providerCostMetadata: { reservedProviderCostUsdMicros: '10000', providerCostUsdMicros: '10000' } },
    ]);
    const [engagement, foreign] = await database.insert(productEngagements).values([
      { tenantId, productKey: 'studio', engagementKey: 'studio' },
      { tenantId: otherId, productKey: 'studio', engagementKey: 'studio' },
    ]).returning();
    const contract = (engagementId: string) => ({ engagementId, planVersionId: crypto.randomUUID(), version: 1,
      terms: {}, termsSha256: 'a'.repeat(64), startsAt: new Date('2026-12-01'), endsAt: new Date('2027-01-01'), createdBy: 'fixture' });
    const [local, remote] = await database.insert(productContracts).values([contract(engagement.id), contract(foreign.id)]).returning();
    const usage = { capability: 'image', reservedMinor: 1n, pricingSnapshot: { fixture: true }, reservedProviderCostUsdMicros: 10n };
    await database.insert(productContractUsage).values([
      { ...usage, contractId: local.id, requestKey: 'settled', status: 'settled', actualMinor: 1n, actualProviderCostUsdMicros: 7n },
      { ...usage, contractId: local.id, requestKey: 'held' },
      { ...usage, contractId: local.id, requestKey: 'terminated', status: 'released', actualMinor: 0n, actualProviderCostUsdMicros: 3n },
      { ...usage, contractId: remote.id, requestKey: 'remote', reservedProviderCostUsdMicros: 10000n },
    ]);
    const workspace = { tenantId, product: 'ai-workspace' as const, alertUsdMicros: 100n };
    const studio = { tenantId, product: 'studio' as const, alertUsdMicros: 18n };
    await expect(readScopedCostAlerts(database, [workspace, studio, { ...workspace, tenantId: otherId, alertUsdMicros: null }])).resolves.toEqual([
      { tenantId, product: 'ai-workspace', thresholdUsdMicros: '100', settledUsdMicros: '40', heldUsdMicros: '60', reviewRows: '1', status: 'threshold-reached' },
      { tenantId, product: 'studio', thresholdUsdMicros: '18', settledUsdMicros: '10', heldUsdMicros: '10', reviewRows: '0', status: 'threshold-reached' },
    ]);
    await expect(readScopedCostAlerts(database, [{ ...workspace, alertUsdMicros: 101n }])).resolves.toMatchObject([{ status: 'review-required' }]);
  } finally {
    await fixture.client.close();
  }
});

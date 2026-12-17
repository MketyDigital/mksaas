/** @jest-environment node */
import { aiRequests, productContractUsage } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { formatProviderUsdMicros, readSharedCapabilityCostOverview } from './shared-capability-cost-overview';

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
      { ...studio, requestKey: 'missing', pricingSnapshot: { fixture: true } },
      { ...studio, requestKey: 'reuse:fixture', status: 'settled', actualMinor: 1n },
    ]);
    const result = await readSharedCapabilityCostOverview(database);
    expect(result).toEqual({
      workspace: { settledUsdMicros: '20', heldUsdMicros: '60', reviewRows: '1', unresolvedRows: '2' },
      studio: { settledUsdMicros: '30', heldUsdMicros: '60', reviewRows: '1', unresolvedRows: '2' },
    });
    expect(formatProviderUsdMicros('1234567')).toBe('$1.234567');
    expect(formatProviderUsdMicros('0')).toBe('$0.000000');
  } finally {
    await fixture.client.close();
  }
});

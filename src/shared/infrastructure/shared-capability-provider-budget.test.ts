/** @jest-environment node */
import { eq } from 'drizzle-orm';

import { aiRequests, productContractUsage } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { assertSharedCapabilityProviderBudget } from './shared-capability-provider-budget';

it('serializes both product claims, retains unknown holds and counts settled costs without a reset', async () => {
  const fixture = await enterprisePostgres([productContractUsage]);
  const previous = process.env.MKETY_SHARED_CAPABILITY_PROVIDER_LIMIT_USD_MICROS;
  try {
    const { database } = fixture;
    const tenantId = crypto.randomUUID();
    const contractId = crypto.randomUUID();
    const workspace = (amount: bigint) => database.transaction(async (tx) => {
      await assertSharedCapabilityProviderBudget(tx, amount);
      const [row] = await tx.insert(aiRequests).values({
        tenantId, idempotencyKey: crypto.randomUUID(), modelAlias: 'workspace-capability',
        providerKey: 'azure-openai', nativeModel: 'fixture', status: 'reconciliation_required',
        reservedCredits: 1n, startedAt: new Date('2025-01-01T00:00:00Z'),
        providerCostMetadata: { meteringProduct: 'ai-workspace', reservedProviderCostUsdMicros: amount.toString() },
      }).returning();
      return row;
    });
    const studio = (amount: bigint) => database.transaction(async (tx) => {
      await assertSharedCapabilityProviderBudget(tx, amount);
      const [row] = await tx.insert(productContractUsage).values({
        contractId, requestKey: crypto.randomUUID(), capability: 'image', reservedMinor: 1n,
        pricingSnapshot: { fixture: true }, reservedProviderCostUsdMicros: amount,
      }).returning();
      return row;
    });
    delete process.env.MKETY_SHARED_CAPABILITY_PROVIDER_LIMIT_USD_MICROS;
    await expect(workspace(1n)).rejects.toThrow('budget unavailable');
    process.env.MKETY_SHARED_CAPABILITY_PROVIDER_LIMIT_USD_MICROS = '100';
    const [w, s] = await Promise.allSettled([workspace(60n), studio(60n)]);
    expect([w, s].filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    if (w.status === 'fulfilled') {
      await expect(studio(41n)).rejects.toThrow('budget exhausted');
      await database.update(aiRequests).set({ status: 'completed', providerCostMetadata: {
        ...w.value.providerCostMetadata, providerCostUsdMicros: '20',
      } }).where(eq(aiRequests.id, w.value.id));
    } else if (s.status === 'fulfilled') {
      await expect(workspace(41n)).rejects.toThrow('budget exhausted');
      await database.update(productContractUsage).set({ status: 'settled', actualMinor: 1n, actualProviderCostUsdMicros: 20n })
        .where(eq(productContractUsage.id, s.value.id));
    }
    await expect(workspace(81n)).rejects.toThrow('budget exhausted');
    const released = await studio(80n);
    await database.update(productContractUsage).set({ status: 'released', actualMinor: 0n, actualProviderCostUsdMicros: 0n })
      .where(eq(productContractUsage.id, released.id));
    await database.insert(productContractUsage).values({
      contractId, requestKey: 'reuse:fixture', capability: 'image', reservedMinor: 1n, actualMinor: 1n, status: 'settled',
    });
    await expect(workspace(80n)).resolves.toMatchObject({ status: 'reconciliation_required' });
    await database.update(aiRequests).set({ providerCostMetadata: { meteringProduct: 'ai-workspace' } })
      .where(eq(aiRequests.tenantId, tenantId));
    await expect(studio(1n)).rejects.toThrow('requires review');
  } finally {
    if (previous === undefined) delete process.env.MKETY_SHARED_CAPABILITY_PROVIDER_LIMIT_USD_MICROS;
    else process.env.MKETY_SHARED_CAPABILITY_PROVIDER_LIMIT_USD_MICROS = previous;
    await fixture.client.close();
  }
});

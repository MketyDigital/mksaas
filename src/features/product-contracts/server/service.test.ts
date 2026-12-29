/** @jest-environment node */
import { eq } from 'drizzle-orm';
import { readFileSync } from 'node:fs';

import { createDrizzleBillingRepository } from '@/features/billing/server/drizzle-repository';
import { applyVerifiedSettlement } from '@/features/billing/server/settlement-service';
import { createMketyPaymentReference } from '@/features/payments/reference';
import * as schema from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { allocateVerifiedContractPayment, recordVerifiedProductContractRefund, startProductContractCheckout } from './payment';
import { recoverStudioCapabilityAccounting } from './studio-capability-recovery';
import { createProductContractService } from './service';
import { normalizeProductTerms, studioContractRole } from './terms';

const now = new Date('2026-09-17T00:00:00Z');
const terms = {
  legalVersion: 'v1', parties: 'Fixture parties', signatorySubject: 'subject', startsAt: '2026-09-01T00:00:00Z',
  endsAt: '2050-10-01T00:00:00Z', currency: 'USD', commitmentMinor: '1000', minimumFundingMinor: '500',
  serviceFeeMinor: '100', spendingLimitMinor: '900', fundingMode: 'prepaid_partial', engagementType: 'fixed_project',
  capabilities: ['render', 'analysis'], rateVersion: 'r1', rightsAndData: 'Fixture rights', serviceAndCancellation: 'Fixture support',
};

it('pins deterministic terms and rejects malformed or inconsistent funding', () => {
  expect(normalizeProductTerms(terms).hash).toBe(normalizeProductTerms({ ...terms, capabilities: ['analysis', 'render', 'render'] }).hash);
  expect(() => normalizeProductTerms({ ...terms, commitmentMinor: 'invalid' })).toThrow();
  expect(() => normalizeProductTerms({ ...terms, fundingMode: 'full_period' })).toThrow();
});

it('validates noncash trial and paid promotion without changing legacy terms', () => {
  const project = '11111111-1111-4111-8111-111111111111';
  const trial = { ...terms, startsAt: '2026-09-17T00:00:00Z', endsAt: '2026-09-19T00:00:00Z', commitmentMinor: '0', minimumFundingMinor: '0', serviceFeeMinor: '0', spendingLimitMinor: '100', fundingMode: 'full_period', capabilities: ['video-generation', 'media-delivery'], studioProjectIds: [project], studioTrial: { maxAttempts: 1, maxDurationMs: 5000, modes: ['text'] } };
  expect(normalizeProductTerms(trial).terms.studioTrial?.maxAttempts).toBe(1);
  expect(() => normalizeProductTerms({ ...trial, minimumFundingMinor: '1' })).toThrow();
  expect(() => normalizeProductTerms({ ...trial, capabilities: ['video-generation', 'language'] })).toThrow();
  expect(() => normalizeProductTerms({ ...trial, studioPromotionPercent: 70 })).toThrow();
  expect(() => normalizeProductTerms({ ...terms, studioPromotionPercent: 70, spendingLimitMinor: '1285' })).not.toThrow();
  expect(() => normalizeProductTerms({ ...terms, studioPromotionPercent: 70, spendingLimitMinor: '1286' })).toThrow();
});

it('grants agreement rights only to named subjects and preserves older terms hashes', () => {
  const original = normalizeProductTerms(terms);
  const members = normalizeProductTerms({ ...terms, memberSubjects: ['seat-b', 'seat-a', 'seat-b'] });
  expect(members.hash).toBe(normalizeProductTerms({ ...terms, memberSubjects: ['seat-a', 'seat-b'] }).hash);
  expect(members.hash).not.toBe(original.hash);
  expect(studioContractRole(original.terms, 'seat-a')).toBeNull();
  expect(studioContractRole(members.terms, 'seat-a')).toBe('member');
  expect(studioContractRole(members.terms, 'subject')).toBe('signatory');
  expect(studioContractRole(members.terms, 'other-tenant-member')).toBeNull();
  const a = '11111111-1111-4111-8111-111111111111';
  const b = '22222222-2222-4222-8222-222222222222';
  const projects = normalizeProductTerms({ ...terms, studioProjectIds: [b, a, b] });
  expect(projects.hash).toBe(normalizeProductTerms({ ...terms, studioProjectIds: [a, b] }).hash);
  expect(projects.hash).not.toBe(original.hash);
  expect(original.terms.studioProjectIds).toBeUndefined();
  expect(() => normalizeProductTerms({ ...terms, studioProjectIds: [] })).toThrow();
});

it('isolates product contracts and applies paid allowances exactly once under concurrency', async () => {
  const fixture = await enterprisePostgres([schema.productEngagements]);
  try {
    const { database } = fixture;
    await fixture.client.exec(readFileSync('src/shared/db/migrations/0055_product_contracts.sql', 'utf8'));
    await fixture.client.exec(readFileSync('src/shared/db/migrations/0056_product_capability_evidence.sql', 'utf8'));
    await fixture.client.exec(readFileSync('src/shared/db/migrations/0057_product_provider_cost.sql', 'utf8'));
    await fixture.client.exec(readFileSync('src/shared/db/migrations/0058_internal_contract_cost_policy.sql', 'utf8'));
    await fixture.client.exec(readFileSync('src/shared/db/migrations/0060_studio_lineage_and_recovery.sql', 'utf8').split('--> statement-breakpoint')[1]);
    const service = createProductContractService(database);
    const tenant = crypto.randomUUID();
    const studio = await service.openEngagement(tenant, 'studio', 'project');
    const enterprise = await service.openEngagement(tenant, 'enterprise-ai', 'project');
    await expect(service.openEngagement(tenant, 'studio', 'project')).resolves.toEqual(studio);
    await expect(service.draft(studio, 'operator', { ...terms, providerCostLimitUsdMicros: '60' })).rejects.toThrow('separately');
    const first = await service.draft(studio, 'operator', terms);
    const second = await service.draft(enterprise, 'operator', terms);
    expect(first.planVersionId).not.toBe(second.planVersionId);
    await service.offer(studio, first.id, 'operator', now);
    await expect(service.respond(studio, first.id, 'wrong', first.termsSha256, true, now)).rejects.toThrow('signatory');
    await expect(service.respond(studio, first.id, 'subject', second.termsSha256 + 'x', true, now)).rejects.toThrow('version');
    await expect(service.prepareCheckout(studio, first.id, 'nowpayments', 500n, now)).rejects.toThrow('unavailable');
    await service.respond(studio, first.id, 'subject', first.termsSha256, true, now);
    await expect(service.provision(studio, first.id, 'operator', now)).rejects.toThrow('funded');
    const adapter = { provider: 'nowpayments', createCheckout: jest.fn().mockResolvedValue({
      provider: 'nowpayments', checkoutUrl: 'https://gateway.example/pay',
    }) } as never;
    const issued = await startProductContractCheckout(database, studio, first.id, 500n, adapter, 'https://studio.mkety.com');
    const checkout = await database.query.billingCheckouts.findFirst({ where: eq(schema.billingCheckouts.id, issued.id) });
    if (!checkout) throw new Error('Fixture checkout unavailable.');
    const occurredAt = new Date();
    const repository = createDrizzleBillingRepository(database);
    const normalized = {
      provider: 'nowpayments' as const, providerEventId: 'fixture-event', providerPaymentId: 'fixture-payment',
      subscriptionId: checkout.subscriptionId, billingPeriodId: checkout.billingPeriodId,
      amountExpectedMinor: 500n, amountPaidMinor: 500n, currencyExpected: 'USD', currencyPaid: 'USD',
      occurredAt, status: 'verified_success' as const, rawReference: createMketyPaymentReference('saas', checkout.id),
    };
    await expect(applyVerifiedSettlement(repository, { ...normalized, currencyPaid: 'NGN' })).rejects.toThrow();
    const receipt = await applyVerifiedSettlement(repository, normalized);
    const subscription = await database.query.billingSubscriptions.findFirst({ where: eq(schema.billingSubscriptions.id, checkout.subscriptionId) });
    expect(subscription?.status).toBe('pending_payment');
    await database.update(schema.billingCheckouts).set({ status: 'completed' }).where(eq(schema.billingCheckouts.id, checkout.id));
    await expect(allocateVerifiedContractPayment(database, checkout.id, receipt.settlementId, occurredAt)).resolves.toBe('applied');
    await expect(allocateVerifiedContractPayment(database, checkout.id, receipt.settlementId, occurredAt)).resolves.toBe('duplicate');
    await expect(service.access(studio, first.id, now)).resolves.toBeNull();
    await service.provision(studio, first.id, 'operator', now);
    await expect(service.access(enterprise, first.id, now)).rejects.toThrow('unavailable');
    await expect(service.reserve(studio, first.id, 'wrong-rate', 'render', 1n, now, 'r2')).rejects.toThrow('rate version');
    const held = await Promise.allSettled(['one', 'two'].map((key) => service.reserve(studio, first.id, key, 'render', 300n, now)));
    expect(held.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const request = held[0].status === 'fulfilled' ? 'one' : 'two';
    await service.settleUsage(studio, first.id, request, { status: 'unknown' });
    await expect(service.reserve(studio, first.id, 'three', 'render', 200n, now)).rejects.toThrow('exhausted');
    await service.settleUsage(studio, first.id, request, { status: 'measured', actualMinor: 100n });
    await service.settleUsage(studio, first.id, request, { status: 'measured', actualMinor: 100n });
    await expect(service.reserve(studio, first.id, 'three', 'render', 200n, now)).resolves.toEqual({ created: true, rateVersion: 'r1' });
    const identity = { routeId: 'route-a', provider: 'test', deployment: 'model-a', version: 'v1' };
    const price = { ...identity, projectId: 'project-a', rateVersion: 'r1',
      meters: [{ meter: 'requests', maxQuantity: '2', minorPerUnit: '10', providerUsdMicrosPerUnit: '20' }] };
    const evidence = { ...identity, usage: { status: 'reported', units: [{ meter: 'requests', quantity: '1' }] } };
    await expect(service.reserve(studio, first.id, 'priced', 'render', 20n, now, 'r1', price)).rejects.toThrow('cost envelope');
    await expect(service.approveProviderCostPolicy(enterprise, first.id, 'ops', '60', now)).rejects.toThrow('unavailable');
    await service.approveProviderCostPolicy(studio, first.id, 'ops', '60', now);
    await service.approveProviderCostPolicy(studio, first.id, 'other-ops', '60', now);
    await expect(service.approveProviderCostPolicy(studio, first.id, 'ops', '61', now)).rejects.toThrow('already approved');
    const approved = await database.query.productContracts.findFirst({ where: eq(schema.productContracts.id, first.id) });
    expect(approved).toMatchObject({ termsSha256: first.termsSha256, terms: first.terms,
      internalCostPolicy: { limitUsdMicros: '60', approvedBy: 'ops', termsSha256: first.termsSha256 } });
    await database.insert(schema.aiRequests).values({
      tenantId: tenant, idempotencyKey: 'workspace-fixture', modelAlias: 'workspace-capability',
      providerKey: 'azure-openai', nativeModel: 'fixture', status: 'reconciliation_required', reservedCredits: 1n,
      providerCostMetadata: { meteringProduct: 'ai-workspace', reservedProviderCostUsdMicros: '10000' },
    });
    // Workspace exposure is monitored but cannot block this funded Studio contract.
    await service.reserve(studio, first.id, 'priced', 'render', 20n, now, 'r1', price);
    await expect(service.settleUsage(studio, first.id, 'priced', { status: 'measured', actualMinor: 10n })).rejects.toThrow('recorded evidence');
    await service.recordCapabilityReceipt(studio, first.id, 'priced', evidence);
    await expect(service.settleUsage(studio, first.id, 'priced', { status: 'not-dispatched' })).rejects.toThrow('recorded evidence');
    await expect(service.recordCapabilityReceipt(studio, first.id, 'priced', { ...evidence, usage: { status: 'unknown' } })).rejects.toThrow('Conflicting');
    await expect(service.recordCapabilityReceipt(enterprise, first.id, 'priced', evidence)).rejects.toThrow('unavailable');
    // New service instance simulates a restart after evidence was committed.
    const recovered = createProductContractService(database);
    await expect(recoverStudioCapabilityAccounting(database)).resolves.toEqual({ studioSettled: 1, studioHeld: 0 });
    await expect(recoverStudioCapabilityAccounting(database)).resolves.toEqual({ studioSettled: 0, studioHeld: 0 });
    await recovered.settleRecordedCapability(studio, first.id, 'priced');
    const stored = await database.query.productContractUsage.findFirst({ where: eq(schema.productContractUsage.requestKey, 'priced') });
    expect(stored).toMatchObject({ status: 'settled', actualMinor: 10n, pricingSnapshot: price, providerReceipt: evidence,
      reservedProviderCostUsdMicros: 40n, actualProviderCostUsdMicros: 20n });
    const competing = await Promise.allSettled(['cost-one', 'cost-two'].map((key) =>
      service.reserve(studio, first.id, key, 'render', 20n, now, 'r1', price)));
    expect(competing.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    const costKey = competing[0].status === 'fulfilled' ? 'cost-one' : 'cost-two';
    await service.settleUsage(studio, first.id, costKey, { status: 'unknown' });
    await expect(service.reserve(studio, first.id, 'cost-three', 'render', 20n, now, 'r1', price)).rejects.toThrow('provider cost envelope');
    await service.settleUsage(studio, first.id, costKey, { status: 'not-dispatched' });
    await expect(service.reserve(studio, first.id, 'cost-three', 'render', 20n, now, 'r1', price)).resolves.toMatchObject({ created: true });
    await service.settleUsage(studio, first.id, 'cost-three', { status: 'not-dispatched' });
    const fractional = { ...price, arithmetic: 'decimal-v1', meters: [
      { meter: 'gpu-seconds', maxQuantity: '1.500', minorPerUnit: '0.4', providerUsdMicrosPerUnit: '0.225' },
      { meter: 'tokens', maxQuantity: '5000', minorPerUnit: '0.00008', providerUsdMicrosPerUnit: '0.00005' },
    ] };
    await service.reserve(studio, first.id, 'fractional', 'render', 1n, now, 'r1', fractional);
    await expect(service.reserve(studio, first.id, 'fractional', 'render', 1n, now, 'r1', fractional))
      .resolves.toMatchObject({ created: false });
    await service.recordCapabilityReceipt(studio, first.id, 'fractional', {
      ...identity, usage: { status: 'reported', units: [
        { meter: 'gpu-seconds', quantity: '0.25' }, { meter: 'tokens', quantity: '2500' },
      ] },
    });
    await recovered.settleRecordedCapability(studio, first.id, 'fractional');
    await recovered.settleRecordedCapability(studio, first.id, 'fractional');
    expect(await database.query.productContractUsage.findFirst({ where: eq(schema.productContractUsage.requestKey, 'fractional') }))
      .toMatchObject({ status: 'settled', reservedMinor: 1n, actualMinor: 1n,
        reservedProviderCostUsdMicros: 1n, actualProviderCostUsdMicros: 1n });
    const reuse = { requestKey: 'reuse:' + 'a'.repeat(64), capability: 'render', rateVersion: 'r1',
      resultFingerprint: 'b'.repeat(64), amountMinor: 5n };
    const replays = await Promise.all([service, recovered].map((ledger) => ledger.chargeReusedService(studio, first.id, reuse, now)));
    expect(replays.filter(({ charged }) => charged)).toHaveLength(1);
    await expect(service.chargeReusedService(studio, first.id, { ...reuse, resultFingerprint: 'c'.repeat(64) }, now))
      .rejects.toThrow('conflict');
    expect(await database.query.productContractUsage.findFirst({ where: eq(schema.productContractUsage.requestKey, reuse.requestKey) }))
      .toMatchObject({ status: 'settled', actualMinor: 5n, pricingSnapshot: null,
        reservedProviderCostUsdMicros: null, actualProviderCostUsdMicros: null });
    const amendment = await service.draft(studio, 'operator', { ...terms, rateVersion: 'r2' });
    await service.offer(studio, amendment.id, 'operator', now);
    await expect(service.provision(studio, amendment.id, 'operator', now)).rejects.toThrow('funded');
    await expect(service.access(studio, first.id, now)).resolves.toMatchObject({ rateVersion: 'r1' });
    await service.respond(studio, amendment.id, 'subject', amendment.termsSha256, false, now);
    await expect(recordVerifiedProductContractRefund(database, checkout.id, 'wrong-payment', occurredAt)).rejects.toThrow('does not match');
    await expect(recordVerifiedProductContractRefund(database, checkout.id, 'fixture-payment', occurredAt)).resolves.toBe('applied');
    await expect(recordVerifiedProductContractRefund(database, checkout.id, 'fixture-payment', occurredAt)).resolves.toBe('duplicate');
    await expect(allocateVerifiedContractPayment(database, checkout.id, receipt.settlementId, occurredAt)).resolves.toBe('duplicate');
    await expect(service.reserve(studio, first.id, 'four', 'render', 1n, now)).rejects.toThrow('unavailable');
    await expect(service.access(studio, first.id, now)).resolves.toBeNull();
    await expect(service.settleUsage(studio, first.id, 'three', { status: 'measured', actualMinor: 50n })).resolves.toBeUndefined();

    await service.offer(enterprise, second.id, 'operator', now);
    await service.respond(enterprise, second.id, 'subject', second.termsSha256, true, now);
    const early = await service.prepareCheckout(enterprise, second.id, 'nowpayments', 500n, now);
    await expect(recordVerifiedProductContractRefund(database, early.id, 'early-refund', now)).resolves.toBe('applied');
    await expect(service.provision(enterprise, second.id, 'operator', now)).rejects.toThrow('funded');
    expect(await database.query.billingCheckouts.findFirst({ where: eq(schema.billingCheckouts.id, early.id) }))
      .toMatchObject({ status: 'refunded' });
  } finally {
    await fixture.client.close();
  }
});

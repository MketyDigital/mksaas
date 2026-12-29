/** @jest-environment node */
import { calculateCapabilityCharge } from '@/features/product-contracts/server/capability-accounting';

import type { SharedCapabilityAdapter, SharedCapabilityRequest, SharedCapabilityResult } from '../providers/capability-contracts';
import { executeScopedCapability } from '../providers/capability-runtime';
import { createStudioCapabilityAdmission } from './studio-capability-admission';

const scope = { product: 'studio' as const, tenantId: 'tenant-a', projectId: 'project-a', idempotencyKey: 'step-a' };
const request: SharedCapabilityRequest = { capability: 'web-search', scope, query: 'football', limit: 5 };
const route = {
  id: 'search-a', provider: 'web-iq', deployment: 'search', version: 'v1', capability: 'web-search' as const,
  allowedProducts: ['studio' as const], enabled: true, billingClass: 'azure-direct' as const,
};
const receipt = { routeId: route.id, provider: route.provider, deployment: route.deployment, version: route.version };
const contract = { tenantId: scope.tenantId, productKey: 'studio' as const, engagementId: 'engagement-a' };
function fixture(usage: SharedCapabilityResult['receipt']['usage']) {
  let evidence: unknown;
  const ledger = {
    reserve: jest.fn().mockResolvedValue({ created: true, rateVersion: 'r1' }),
    settleUsage: jest.fn().mockResolvedValue(undefined),
    recordCapabilityReceipt: jest.fn(async (_scope, _id, _key, value: unknown) => { evidence = value; }),
    settleRecordedCapability: jest.fn(async () => {
      calculateCapabilityCharge(ledger.reserve.mock.calls[0][7], evidence);
    }),
  };
  const execute = jest.fn().mockResolvedValue({ output: { capability: 'web-search', results: [] }, receipt: { ...receipt, usage } });
  const adapter: SharedCapabilityAdapter = { route, execute };
  const price = jest.fn().mockResolvedValue({
    ...receipt, rateVersion: 'r1', meters: [{ meter: 'requests', maxQuantity: 2n, minorPerUnit: 3n, providerUsdMicrosPerUnit: 20n }],
  });
  const authorize = jest.fn().mockResolvedValue(undefined);
  const admit = createStudioCapabilityAdmission({ ledger, contract, contractId: 'contract-a', projectId: scope.projectId, price, authorize });
  const input = { request, scope, routeId: route.id, billingMode: 'sponsored' as const,
    signal: new AbortController().signal, resolve: async () => adapter, admit };
  return { ledger, execute, price, input, authorize };
}
it('reserves the pinned contract rate before dispatch and settles measured usage', async () => {
  const f = fixture({ status: 'reported', units: [{ meter: 'requests', quantity: '1' }] });
  await executeScopedCapability(f.input);
  expect(f.ledger.reserve).toHaveBeenCalledWith(contract, 'contract-a', expect.stringMatching(/^capability:/), 'web-search', 6n, expect.any(Date), 'r1', expect.objectContaining({ rateVersion: 'r1', projectId: scope.projectId }));
  expect(f.ledger.reserve.mock.invocationCallOrder[0]).toBeLessThan(f.execute.mock.invocationCallOrder[0]);
  expect(f.ledger.recordCapabilityReceipt).toHaveBeenCalledWith(contract, 'contract-a', f.ledger.reserve.mock.calls[0][2], expect.objectContaining(receipt));
  expect(f.ledger.settleRecordedCapability).toHaveBeenCalledWith(contract, 'contract-a', f.ledger.reserve.mock.calls[0][2]);
  expect(f.ledger.recordCapabilityReceipt.mock.invocationCallOrder[0]).toBeLessThan(f.ledger.settleRecordedCapability.mock.invocationCallOrder[0]);
});
it('never dispatches a duplicate or unpriced request', async () => {
  const f = fixture({ status: 'unknown' });
  f.ledger.reserve.mockResolvedValueOnce({ created: false, rateVersion: 'r1' });
  await expect(executeScopedCapability(f.input)).rejects.toThrow('already claimed');
  f.price.mockResolvedValueOnce(null);
  await expect(executeScopedCapability(f.input)).rejects.toThrow('approved price');
  expect(f.execute).not.toHaveBeenCalled();
});
it('holds funding for unknown, incomplete or over-limit usage', async () => {
  for (const usage of [
    { status: 'unknown' as const },
    { status: 'reported' as const, units: [] },
    { status: 'reported' as const, units: [{ meter: 'requests', quantity: '3' }] },
  ]) {
    const f = fixture(usage);
    await expect(executeScopedCapability(f.input)).rejects.toThrow();
    expect(f.ledger.settleUsage).toHaveBeenCalledWith(contract, 'contract-a', expect.any(String), { status: 'unknown' });
  }
});
it('refuses a mismatched project before spending', async () => {
  const f = fixture({ status: 'unknown' });
  await expect(executeScopedCapability({ ...f.input, scope: { ...scope, projectId: 'other' } })).rejects.toThrow('outside');
  expect(f.ledger.reserve).not.toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();
});

it('keeps a verified receipt when settlement fails without dispatching again', async () => {
  const f = fixture({ status: 'reported', units: [{ meter: 'requests', quantity: '1' }] });
  f.ledger.settleRecordedCapability.mockRejectedValueOnce(new Error('Interrupted settlement'));
  await expect(executeScopedCapability(f.input)).rejects.toThrow('Interrupted settlement');
  expect(f.ledger.recordCapabilityReceipt).toHaveBeenCalledTimes(1);
  expect(f.ledger.settleUsage).toHaveBeenCalledWith(contract, 'contract-a', expect.any(String), { status: 'unknown' });
  f.ledger.reserve.mockResolvedValueOnce({ created: false, rateVersion: 'r1' });
  await expect(executeScopedCapability(f.input)).rejects.toThrow('already claimed');
  expect(f.execute).toHaveBeenCalledTimes(1);
});

it('refuses an unpriced provider before a reservation or dispatch', async () => {
  const f = fixture({ status: 'unknown' });
  f.price.mockResolvedValueOnce({ ...receipt, rateVersion: 'r1', meters: [{ meter: 'requests', maxQuantity: 2n, minorPerUnit: 3n }] });
  await expect(executeScopedCapability(f.input)).rejects.toThrow('Invalid Studio meter price');
  expect(f.ledger.reserve).not.toHaveBeenCalled();
  expect(f.execute).not.toHaveBeenCalled();
});

it('requires authorization before a hold and rechecks before dispatch', async () => {
  const denied = fixture({ status: 'unknown' });
  denied.authorize.mockRejectedValueOnce(new Error('Seat unavailable'));
  await expect(executeScopedCapability(denied.input)).rejects.toThrow('Seat unavailable');
  expect(denied.ledger.reserve).not.toHaveBeenCalled();
  expect(denied.execute).not.toHaveBeenCalled();

  const revoked = fixture({ status: 'unknown' });
  revoked.authorize.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Seat revoked'));
  await expect(executeScopedCapability(revoked.input)).rejects.toThrow('Seat revoked');
  expect(revoked.authorize).toHaveBeenCalledWith(expect.objectContaining({
    contract, contractId: 'contract-a', scope, capability: 'web-search', rateVersion: 'r1', artifactIds: [],
  }));
  expect(revoked.ledger.reserve).toHaveBeenCalledTimes(1);
  expect(revoked.ledger.settleUsage).toHaveBeenCalledWith(contract, 'contract-a', expect.any(String), { status: 'not-dispatched' });
  expect(revoked.execute).not.toHaveBeenCalled();
});

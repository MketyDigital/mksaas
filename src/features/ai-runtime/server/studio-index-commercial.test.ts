import { indexCacheKey } from '@/shared/media/video-index-lifecycle';
import type { VideoIndexScope } from '@/shared/media/video-index-lifecycle';

import { createStudioIndexCommercialBridge } from './studio-index-commercial';

const scope: VideoIndexScope = { product: 'studio', tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222', contractId: '33333333-3333-4333-8333-333333333333',
  artifactId: '44444444-4444-4444-8444-444444444444', revisionId: '55555555-5555-4555-8555-555555555555',
  rightsDecisionId: '66666666-6666-4666-8666-666666666666', sourceSha256: 'a'.repeat(64),
  sourceDurationMs: 2000, preset: 'standard-video', version: 'video-index-v1' };
const approval = { engagementId: '77777777-7777-4777-8777-777777777777', rateVersion: 'fixture-v1' };
const price = { routeId: 'fixture', provider: 'azure-video-indexer', deployment: 'fixture',
  version: scope.version, projectId: scope.projectId, rateVersion: approval.rateVersion,
  meters: [{ meter: 'index-seconds', maxQuantity: '5', minorPerUnit: '2', providerUsdMicrosPerUnit: '3' }] };
const receipt = { routeId: price.routeId, provider: price.provider, deployment: price.deployment,
  version: price.version, providerRequestId: 'provider-fixture',
  usage: { status: 'reported', units: [{ meter: 'index-seconds', quantity: '2' }] } };
const signal = new AbortController().signal;
function fixture() {
  const ledger = { reserve: jest.fn().mockResolvedValue({ created: true, rateVersion: approval.rateVersion }),
    settleUsage: jest.fn().mockResolvedValue(undefined), recordCapabilityReceipt: jest.fn().mockResolvedValue(undefined),
    settleRecordedCapability: jest.fn().mockResolvedValue(undefined) };
  const authorize = jest.fn().mockResolvedValue(approval);
  const selectPrice = jest.fn().mockResolvedValue(price);
  const measure = jest.fn().mockResolvedValue(receipt);
  const submit = jest.fn().mockResolvedValue('provider-fixture');
  const hold = { capability: 'video-analysis', status: 'held', pricingSnapshot: price, providerReceipt: null,
    reservedMinor: 10n, actualMinor: null, reservedProviderCostUsdMicros: 15n, actualProviderCostUsdMicros: null };
  const readHold = jest.fn().mockResolvedValue(hold);
  const bridge = createStudioIndexCommercialBridge({ ledger, authorize, selectPrice, measure, submit, readHold });
  return { ledger, authorize, selectPrice, measure, submit, readHold, hold, bridge };
}
test('reserves before dispatch and refuses duplicate or incorrect scope', async () => {
  const { bridge, ledger, submit } = fixture();
  const key = await indexCacheKey(scope);
  await expect(bridge.reserveAndSubmit(scope, key, signal)).resolves.toBe('provider-fixture');
  expect(ledger.reserve.mock.invocationCallOrder[0]).toBeLessThan(submit.mock.invocationCallOrder[0]);
  ledger.reserve.mockResolvedValueOnce({ created: false, rateVersion: approval.rateVersion });
  await expect(bridge.reserveAndSubmit(scope, key, signal)).rejects.toThrow('already claimed');
  await expect(bridge.reserveAndSubmit({ ...scope, contractId: scope.artifactId }, key, signal)).rejects.toThrow('scope unavailable');
  expect(submit).toHaveBeenCalledTimes(1);
});
test('releases only proven non-dispatch; retains ambiguous dispatch', async () => {
  const { bridge, ledger, authorize, submit } = fixture();
  const key = await indexCacheKey(scope);
  authorize.mockResolvedValueOnce(approval).mockRejectedValueOnce(new Error('revoked'));
  await expect(bridge.reserveAndSubmit(scope, key, signal)).rejects.toThrow('revoked');
  expect(ledger.settleUsage).toHaveBeenLastCalledWith(expect.anything(), scope.contractId, 'video-index:' + key, { status: 'not-dispatched' });
  submit.mockRejectedValueOnce(new Error('ambiguous'));
  await expect(bridge.reserveAndSubmit(scope, key, signal)).rejects.toThrow('ambiguous');
  expect(ledger.settleUsage).toHaveBeenLastCalledWith(expect.anything(), scope.contractId, 'video-index:' + key, { status: 'unknown' });
});
test('requires exact terminal metering and supports settled replay without new measurement', async () => {
  const { bridge, ledger, measure, readHold, hold } = fixture();
  const key = await indexCacheKey(scope);
  measure.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...receipt, providerRequestId: 'wrong' });
  await expect(bridge.settleTerminal(scope, key, 'provider-fixture', 'completed', signal)).resolves.toBe(false);
  await expect(bridge.settleTerminal(scope, key, 'provider-fixture', 'completed', signal)).resolves.toBe(false);
  expect(ledger.recordCapabilityReceipt).not.toHaveBeenCalled();
  await expect(bridge.settleTerminal(scope, key, 'provider-fixture', 'completed', signal)).resolves.toBe(true);
  expect(ledger.settleRecordedCapability).toHaveBeenCalledTimes(1);
  readHold.mockResolvedValueOnce({ ...hold, status: 'settled', providerReceipt: receipt, actualMinor: 4n, actualProviderCostUsdMicros: 6n });
  await expect(bridge.settleTerminal(scope, key, 'provider-fixture', 'completed', signal)).resolves.toBe(true);
  expect(measure).toHaveBeenCalledTimes(3);
  expect(ledger.settleRecordedCapability).toHaveBeenCalledTimes(1);
});

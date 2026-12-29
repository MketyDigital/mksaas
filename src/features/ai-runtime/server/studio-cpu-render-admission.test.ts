import { createStudioCpuRenderLedgerAdmission, studioCpuRenderUsageKey } from './studio-cpu-render-admission';
import type { StudioCpuRenderAdmission } from './studio-cpu-render-registration';

type Input = Parameters<StudioCpuRenderAdmission['reserve']>[0];
const input = {
  job: { id: '77777777-7777-4777-8777-777777777777', tenantId: '11111111-1111-4111-8111-111111111111',
    projectId: '22222222-2222-4222-8222-222222222222', product: 'studio', operation: 'studio-cpu-render-v1',
    requestSha256: 'a'.repeat(64), state: { status: 'leased' } },
  plan: { contractId: '33333333-3333-4333-8333-333333333333', requestSha256: 'a'.repeat(64) },
  signal: new AbortController().signal,
} as Input;
const approval = { engagementId: '44444444-4444-4444-8444-444444444444', rateVersion: 'fixture-v1' };
const price = { projectId: input.job.projectId, rateVersion: approval.rateVersion, routeId: 'fixture',
  provider: 'studio-cpu', deployment: 'fixture', version: 'cpu-processing-v1',
  meters: [{ meter: 'cpu-seconds', maxQuantity: '10', minorPerUnit: '2', providerUsdMicrosPerUnit: '3' }] };
const receipt = { routeId: price.routeId, provider: price.provider, deployment: price.deployment, version: price.version,
  usage: { status: 'reported', units: [{ meter: 'cpu-seconds', quantity: '4' }] } };
function fixture() {
  const ledger = { reserve: jest.fn().mockResolvedValue({ created: true, rateVersion: approval.rateVersion }),
    settleUsage: jest.fn().mockResolvedValue(undefined), recordCapabilityReceipt: jest.fn().mockResolvedValue(undefined),
    settleRecordedCapability: jest.fn().mockResolvedValue(undefined) };
  const authorize = jest.fn().mockResolvedValue(approval);
  const selectPrice = jest.fn().mockResolvedValue(price);
  const measure = jest.fn().mockResolvedValue(receipt);
  const admission = createStudioCpuRenderLedgerAdmission({ ledger, authorize, selectPrice, measure });
  return { ledger, authorize, selectPrice, measure, admission };
}
test('reserves a bounded approved tariff and settles from measured evidence', async () => {
  const { ledger, authorize, admission } = fixture();
  const hold = await admission.reserve(input);
  expect(hold).not.toBeNull();
  expect(authorize).toHaveBeenCalledTimes(2);
  const scope = { productKey: 'studio', tenantId: input.job.tenantId, engagementId: approval.engagementId };
  const key = studioCpuRenderUsageKey(input);
  expect(ledger.reserve).toHaveBeenCalledWith(scope, input.plan.contractId, key, 'video-render', 20n,
    expect.any(Date), approval.rateVersion, price);
  await hold!.settle({ status: 'failed' });
  expect(ledger.recordCapabilityReceipt).toHaveBeenCalledWith(scope, input.plan.contractId, key, receipt);
  expect(ledger.settleRecordedCapability).toHaveBeenCalledWith(scope, input.plan.contractId, key);
});
test('denies missing authority, missing tariff, revoked authority and duplicate holds', async () => {
  const { ledger, authorize, selectPrice, admission } = fixture();
  authorize.mockResolvedValueOnce(null);
  expect(await admission.reserve(input)).toBeNull();
  selectPrice.mockResolvedValueOnce(null);
  expect(await admission.reserve(input)).toBeNull();
  authorize.mockResolvedValueOnce(approval).mockResolvedValueOnce(null);
  expect(await admission.reserve(input)).toBeNull();
  expect(ledger.reserve).not.toHaveBeenCalled();
  ledger.reserve.mockResolvedValueOnce({ created: false, rateVersion: approval.rateVersion });
  expect(await admission.reserve(input)).toBeNull();
});
test('retains unknown and over-bound usage, only releases proven non-dispatch', async () => {
  const { ledger, measure, admission } = fixture();
  const hold = (await admission.reserve(input))!;
  measure.mockResolvedValueOnce(null);
  await expect(hold.settle({ status: 'failed' })).rejects.toThrow('requires reconciliation');
  measure.mockResolvedValueOnce({ ...receipt, usage: { status: 'reported', units: [{ meter: 'cpu-seconds', quantity: '11' }] } });
  await expect(hold.settle({ status: 'failed' })).rejects.toThrow();
  expect(ledger.recordCapabilityReceipt).not.toHaveBeenCalled();
  await hold.reconcile();
  expect(ledger.settleUsage).toHaveBeenLastCalledWith(expect.anything(), input.plan.contractId, studioCpuRenderUsageKey(input), { status: 'unknown' });
  await hold.release();
  expect(ledger.settleUsage).toHaveBeenLastCalledWith(expect.anything(), input.plan.contractId, studioCpuRenderUsageKey(input), { status: 'not-dispatched' });
});
test('rejects missing provider pricing and a wrong project before reserve', async () => {
  const { ledger, selectPrice, admission } = fixture();
  selectPrice.mockResolvedValueOnce({ ...price, projectId: 'other-project' });
  await expect(admission.reserve(input)).rejects.toThrow('price unavailable');
  selectPrice.mockResolvedValueOnce({ ...price, meters: [{ meter: 'cpu-seconds', maxQuantity: '10', minorPerUnit: '2' }] });
  await expect(admission.reserve(input)).rejects.toThrow('price unavailable');
  expect(ledger.reserve).not.toHaveBeenCalled();
});

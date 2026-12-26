import { assessEconomicAdmission } from './economic-admission';

const envelope = { version: 'full-cost-v1' as const, evidenceRef: 'fixture', additionalCostUsdMicros: '90000', minimumMarginBps: 2500, paymentFeeBps: 300 };
it('checks discounted real revenue against complete unsponsored cost with exact arithmetic', () => {
  const input = { retailMinor: 59n, providerReservedUsdMicros: 210000n, envelope };
  expect(assessEconomicAdmission({ ...input, paymentPercent: 100 }).eligible).toBe(true);
  expect(assessEconomicAdmission({ ...input, paymentPercent: 80 }).eligible).toBe(true);
  expect(assessEconomicAdmission({ ...input, paymentPercent: 70 }).eligible).toBe(false);
  expect(assessEconomicAdmission({ ...input, paymentPercent: 60 }).eligible).toBe(false);
  expect(assessEconomicAdmission({ ...input, paymentPercent: 70 }).fullCostUsdMicros).toBe(300000n);
  expect(() => assessEconomicAdmission({ ...input, paymentPercent: 100, envelope: { ...envelope, additionalCostUsdMicros: '0' } })).toThrow();
});

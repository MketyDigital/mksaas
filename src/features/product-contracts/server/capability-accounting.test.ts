import { calculateCapabilityCharge, normalizeCapabilityPrice } from './capability-accounting';

const identity = { routeId: 'route', provider: 'provider', deployment: 'deployment', version: 'v1' };
const price = {
  ...identity,
  projectId: 'project',
  rateVersion: 'r1',
  arithmetic: 'decimal-v1',
  meters: [
    { meter: 'tokens', maxQuantity: '5000', minorPerUnit: '0.00008', providerUsdMicrosPerUnit: '0.00005' },
    { meter: 'gpu-seconds', maxQuantity: '1.5', minorPerUnit: '0.4', providerUsdMicrosPerUnit: '0.225' },
  ],
};

function measured(seconds: string, tokens = '2500') {
  return { ...identity, usage: { status: 'reported', units: [
    { meter: 'tokens', quantity: tokens }, { meter: 'gpu-seconds', quantity: seconds },
  ] } };
}

it('adds fractional meters before rounding each ledger once', () => {
  expect(calculateCapabilityCharge(price, measured('0.2500'))).toEqual({
    actual: 1n, reserved: 1n, providerActual: 1n, providerReserved: 1n,
  });
  expect(calculateCapabilityCharge(price, measured('0', '0'))).toMatchObject({ actual: 0n, providerActual: 0n });
  expect(() => calculateCapabilityCharge(price, measured('1.500000000001'))).toThrow('exceeds');
});

it('preserves historical integer snapshots and rejects unsupported precision', () => {
  const historical = { ...price, arithmetic: undefined, meters: [
    { meter: 'tokens', maxQuantity: '10', minorPerUnit: '2', providerUsdMicrosPerUnit: '3' },
  ] };
  expect(calculateCapabilityCharge(historical, {
    ...identity, usage: { status: 'reported', units: [{ meter: 'tokens', quantity: '4' }] },
  })).toEqual({ actual: 8n, reserved: 20n, providerActual: 12n, providerReserved: 30n });
  expect(() => normalizeCapabilityPrice({ ...price, arithmetic: undefined })).toThrow('versioned');
  for (const invalid of ['0.0000000000001', '1e-9', '-1', '0.000']) {
    expect(() => normalizeCapabilityPrice({ ...price, meters: [{ ...price.meters[0], minorPerUnit: invalid }] })).toThrow();
  }
});

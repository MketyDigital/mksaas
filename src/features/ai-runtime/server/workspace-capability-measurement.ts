import {
  calculateCapabilityCharge, type CapabilityPriceSnapshot, type CapabilityReceiptSnapshot,
} from '@/features/product-contracts/server/capability-accounting';

/** Validate receipt counters against the exact bounds persisted at admission. */
export function measureWorkspaceCapability(
  price: CapabilityPriceSnapshot,
  receipt: CapabilityReceiptSnapshot,
  inputBound: bigint,
) {
  if (receipt.usage.status !== 'reported') throw new Error('Workspace usage requires reconciliation.');
  const units = new Map(receipt.usage.units.map(({ meter, quantity }) => [meter, quantity]));
  const count = (meter: string) => {
    const quantity = units.get(meter);
    if (!quantity || !/^\d+$/.test(quantity)) throw new Error('Workspace usage requires whole token and search counts.');
    return BigInt(quantity);
  };
  const cachedInputTokens = count('cached-input-tokens');
  const inputTokens = count('input-tokens') + cachedInputTokens;
  const outputTokens = count('output-tokens');
  if (price.meters.some(({ meter }) => meter === 'web-search-requests')) count('web-search-requests');
  const measured = calculateCapabilityCharge(price, receipt);
  if (inputBound <= 0n || inputTokens > inputBound || measured.providerActual === null) {
    throw new Error('Workspace usage exceeds its admitted bounds.');
  }
  return { inputTokens, cachedInputTokens, outputTokens, actualCredits: measured.actual,
    providerCostUsdMicros: measured.providerActual };
}

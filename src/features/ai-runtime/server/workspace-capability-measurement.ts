import {
  calculateCapabilityCharge, type CapabilityPriceSnapshot, type CapabilityReceiptSnapshot,
} from '@/features/product-contracts/server/capability-accounting';

/** Validate receipt counters against the exact bounds persisted at admission. */
export function measureWorkspaceCapability(
  price: CapabilityPriceSnapshot,
  receipt: CapabilityReceiptSnapshot,
  inputBound: bigint,
  speechMeter?: unknown,
) {
  if (receipt.usage.status !== 'reported') throw new Error('Workspace usage requires reconciliation.');
  if (speechMeter !== undefined) {
    if ((speechMeter !== 'speech-characters' && speechMeter !== 'audio-seconds') ||
      price.provider !== 'azure-speech' || price.meters.length !== 1 || price.meters[0]?.meter !== speechMeter ||
      inputBound < 1n || inputBound > (speechMeter === 'speech-characters' ? 2000n : 120n) ||
      price.meters[0].maxQuantity !== inputBound.toString() || receipt.usage.units.length !== 1 ||
      receipt.usage.units[0]?.meter !== speechMeter || receipt.usage.units[0]?.quantity !== inputBound.toString()) {
      throw new Error('Workspace Speech usage requires reconciliation.');
    }
    const measured = calculateCapabilityCharge(price, receipt);
    if (measured.providerActual === null) throw new Error('Workspace Speech pricing unavailable.');
    return { inputTokens: 0n, cachedInputTokens: 0n, outputTokens: 0n, actualCredits: measured.actual,
      providerCostUsdMicros: measured.providerActual };
  }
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

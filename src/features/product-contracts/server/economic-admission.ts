import { z } from 'zod';

import type { normalizeCapabilityPrice } from './capability-accounting';

const micros = z.string().regex(/^[1-9][0-9]{0,15}$/);
export const economicCostEnvelope = z.strictObject({
  version: z.literal('full-cost-v1'),
  evidenceRef: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/),
  // Additional cost allocation excludes the provider reservation to prevent double counting.
  additionalCostUsdMicros: micros,
  minimumMarginBps: z.number().int().min(0).max(9000),
  paymentFeeBps: z.number().int().min(0).max(3000),
}).refine(value => value.minimumMarginBps + value.paymentFeeBps < 10000);

export type EconomicCostEnvelope = z.infer<typeof economicCostEnvelope>;

/** Conservative pre-dispatch check only. No sponsorship deduction, floating
 * point arithmetic or change to the accepted customer price. */
export function assessEconomicAdmission(input: {
  retailMinor: bigint; providerReservedUsdMicros: bigint;
  paymentPercent: 60 | 70 | 80 | 100; envelope: EconomicCostEnvelope;
}) {
  const envelope = economicCostEnvelope.parse(input.envelope);
  if (input.retailMinor <= 0n || input.providerReservedUsdMicros <= 0n ||
      ![60, 70, 80, 100].includes(input.paymentPercent)) throw new Error('Invalid economic admission.');
  const revenue = input.retailMinor * 10000n * BigInt(input.paymentPercent) / 100n;
  const fullCost = input.providerReservedUsdMicros + BigInt(envelope.additionalCostUsdMicros);
  const affordableCost = revenue * BigInt(10000 - envelope.minimumMarginBps - envelope.paymentFeeBps) / 10000n;
  return { eligible: fullCost <= affordableCost, revenueUsdMicros: revenue, fullCostUsdMicros: fullCost, affordableCostUsdMicros: affordableCost };
}

/** Shared pure Studio admission rule. No remote I/O. Historical paths remain
 * readable; the mandatory production switch applies to video only. */
export function studioEconomicQuoteEligible(input: {
  currency: string; trial: boolean; paymentPercent: 60 | 70 | 80 | 100;
  capability: string; quote: ReturnType<typeof normalizeCapabilityPrice> | null;
  requireFullCost: boolean;
}) {
  if (input.trial) return true;
  const { quote } = input;
  if (input.requireFullCost && input.capability === 'video-generation' &&
      (!quote?.price.economicEnvelope || quote.price.arithmetic !== 'studio-video-output-v1')) return false;
  if (!quote?.price.economicEnvelope) return true;
  return input.currency === 'USD' && quote.providerReserved !== null && assessEconomicAdmission({
    retailMinor: quote.reserved, providerReservedUsdMicros: quote.providerReserved,
    paymentPercent: input.paymentPercent, envelope: quote.price.economicEnvelope,
  }).eligible;
}

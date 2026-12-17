import { z } from 'zod';

const identifier = z.string().min(1).max(200);
const meter = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
const quantity = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);
const positive = quantity.refine((value) => value !== '0');
const identity = {
  routeId: identifier,
  provider: identifier,
  deployment: identifier,
  version: identifier,
};

export const capabilityPriceSnapshot = z.strictObject({
  ...identity,
  projectId: identifier,
  rateVersion: identifier,
  meters: z.array(z.strictObject({ meter, maxQuantity: quantity, minorPerUnit: positive, providerUsdMicrosPerUnit: positive.optional() })).min(1).max(32),
});
export const capabilityReceiptSnapshot = z.strictObject({
  ...identity,
  providerRequestId: identifier.optional(),
  usage: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('unknown') }),
    z.strictObject({ status: z.literal('reported'), units: z.array(z.strictObject({ meter, quantity })).max(32) }),
  ]),
});
export type CapabilityPriceSnapshot = z.infer<typeof capabilityPriceSnapshot>;
export type CapabilityReceiptSnapshot = z.infer<typeof capabilityReceiptSnapshot>;

export function normalizeCapabilityPrice(value: unknown) {
  const price = capabilityPriceSnapshot.parse(value);
  price.meters.sort((a, b) => a.meter.localeCompare(b.meter));
  if (new Set(price.meters.map((item) => item.meter)).size !== price.meters.length) {
    throw new Error('Duplicate capability price meter.');
  }
  const reserved = price.meters.reduce((total, item) => total + BigInt(item.maxQuantity) * BigInt(item.minorPerUnit), 0n);
  if (reserved <= 0n || reserved > 9_999_999_999_999_999n) throw new Error('Invalid capability price total.');
  const metered = price.meters.filter((item) => item.providerUsdMicrosPerUnit !== undefined);
  if (metered.length !== 0 && metered.length !== price.meters.length) throw new Error('Incomplete provider pricing.');
  const providerReserved = metered.length ? metered.reduce((total, item) =>
    total + BigInt(item.maxQuantity) * BigInt(item.providerUsdMicrosPerUnit!), 0n) : null;
  if (providerReserved !== null && (providerReserved <= 0n || providerReserved > 9_999_999_999_999_999n)) {
    throw new Error('Invalid provider reservation.');
  }
  return { price, reserved, providerReserved };
}

export function normalizeCapabilityReceipt(value: unknown) {
  const receipt = capabilityReceiptSnapshot.parse(value);
  if (receipt.usage.status === 'reported') receipt.usage.units.sort((a, b) => a.meter.localeCompare(b.meter));
  return receipt;
}

export function assertCapabilityReceiptIdentity(price: CapabilityPriceSnapshot, receipt: CapabilityReceiptSnapshot) {
  if (receipt.routeId !== price.routeId || receipt.provider !== price.provider ||
      receipt.deployment !== price.deployment || receipt.version !== price.version) {
    throw new Error('Capability receipt route mismatch.');
  }
}

/** Recompute only from stored, bounded, complete measurements and the original price. */
export function calculateCapabilityCharge(priceValue: unknown, receiptValue: unknown) {
  const { price, reserved, providerReserved } = normalizeCapabilityPrice(priceValue);
  const receipt = normalizeCapabilityReceipt(receiptValue);
  assertCapabilityReceiptIdentity(price, receipt);
  if (receipt.usage.status !== 'reported') throw new Error('Capability usage requires reconciliation.');
  const meters = new Map(price.meters.map((item) => [item.meter, item]));
  let actual = 0n;
  let providerActual = 0n;
  const seen = new Set<string>();
  for (const unit of receipt.usage.units) {
    const rate = meters.get(unit.meter);
    if (!rate || seen.has(unit.meter) || BigInt(unit.quantity) > BigInt(rate.maxQuantity)) {
      throw new Error('Capability usage exceeds or conflicts with the reservation.');
    }
    seen.add(unit.meter);
    actual += BigInt(unit.quantity) * BigInt(rate.minorPerUnit);
    if (rate.providerUsdMicrosPerUnit !== undefined) providerActual += BigInt(unit.quantity) * BigInt(rate.providerUsdMicrosPerUnit);
  }
  if (seen.size !== meters.size || actual > reserved) throw new Error('Capability usage is incomplete.');
  return { actual, reserved, providerReserved, providerActual: providerReserved === null ? null : providerActual };
}

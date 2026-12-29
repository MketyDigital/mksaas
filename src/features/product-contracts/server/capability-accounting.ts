import { z } from 'zod';

import { economicCostEnvelope } from './economic-admission';

const identifier = z.string().min(1).max(200);
const meter = z.string().regex(/^[a-z][a-z0-9-]{0,79}$/);
// Strings preserve exact meter values across JSON and database replay.
const quantity = z.string().regex(/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,12})?$/);
const scale = 10n ** 12n;
const productScale = scale * scale;

function decimalAtoms(value: string): bigint {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * scale + BigInt(fraction.padEnd(12, '0'));
}

function canonicalDecimal(value: string): string {
  return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
}

// Convert to each ledger's integer unit once per operation, after summing.
function charge(atoms: bigint): bigint {
  return (atoms + productScale - 1n) / productScale;
}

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
  arithmetic: z.enum(['decimal-v1', 'studio-video-output-v1']).optional(),
  economicEnvelope: economicCostEnvelope.optional(),
  meters: z.array(z.strictObject({ meter, maxQuantity: quantity, minorPerUnit: quantity, providerUsdMicrosPerUnit: quantity.optional() })).min(1).max(32),
});
export const generatedArtifactEvidence = z.strictObject({
  artifactId: z.uuid(), revisionId: z.uuid(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  byteLength: z.number().int().min(1).max(24_000_000),
  contentType: z.enum(['image/png', 'audio/wav', 'audio/mpeg', 'video/mp4']),
});
export const videoReviewEvidence = z.strictObject({
  reviewId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/),
  requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  outputSha256: z.string().regex(/^[a-f0-9]{64}$/),
  codeRevision: z.string().regex(/^[a-f0-9]{40}$/),
  weightsManifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  provenanceRef: identifier,
  durationMs: z.number().int().min(1).max(30050),
  resolution: z.enum(['720p', '1080p']).optional(),
  safety: z.literal('passed'),
  provenance: z.literal('passed'),
  fidelity: z.strictObject({
    sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
    outputSha256: z.string().regex(/^[a-f0-9]{64}$/),
    outputDurationMs: z.number().int().min(1).max(30050),
    reviewId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/),
    motion: z.literal('passed'), facts: z.literal('passed'), timing: z.literal('passed'),
  }).optional(),
});
export const capabilityReceiptSnapshot = z.strictObject({
  ...identity,
  providerRequestId: identifier.optional(),
  outputArtifact: generatedArtifactEvidence.optional(),
  videoReview: videoReviewEvidence.optional(),
  usage: z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('unknown') }),
    z.strictObject({ status: z.literal('reported'), units: z.array(z.strictObject({ meter, quantity })).max(32) }),
  ]),
});
export type CapabilityPriceSnapshot = z.infer<typeof capabilityPriceSnapshot>;
export type CapabilityReceiptSnapshot = z.infer<typeof capabilityReceiptSnapshot>;

export function normalizeCapabilityPrice(value: unknown) {
  const price = capabilityPriceSnapshot.parse(value);
  if (!price.arithmetic && price.meters.some((item) =>
    [item.maxQuantity, item.minorPerUnit, item.providerUsdMicrosPerUnit].some((value) => value?.includes('.')))) {
    throw new Error('Fractional pricing requires a versioned arithmetic policy.');
  }
  price.meters.sort((a, b) => a.meter.localeCompare(b.meter));
  if (new Set(price.meters.map((item) => item.meter)).size !== price.meters.length) {
    throw new Error('Duplicate capability price meter.');
  }
  for (const item of price.meters) {
    item.maxQuantity = canonicalDecimal(item.maxQuantity);
    item.minorPerUnit = canonicalDecimal(item.minorPerUnit);
    if (item.providerUsdMicrosPerUnit !== undefined) {
      item.providerUsdMicrosPerUnit = canonicalDecimal(item.providerUsdMicrosPerUnit);
    }
  }
  if (price.arithmetic === 'studio-video-output-v1') {
    const [gpu, clip] = price.meters;
    if (price.provider !== 'ltx-self-hosted' || price.meters.length !== 2 || gpu?.meter !== 'allocated-gpu-seconds' || gpu.minorPerUnit !== '0' ||
        !gpu.providerUsdMicrosPerUnit || gpu.providerUsdMicrosPerUnit === '0' || gpu.maxQuantity === '0' || clip?.meter !== 'output-clip' ||
        clip.maxQuantity !== '1' || clip.minorPerUnit === '0' || clip.providerUsdMicrosPerUnit !== '0') throw new Error('Invalid Studio output tariff.');
  } else if (price.meters.some(item => item.minorPerUnit === '0' || item.providerUsdMicrosPerUnit === '0')) {
    throw new Error('Invalid capability price rate.');
  }
  const reserved = charge(price.meters.reduce((total, item) =>
    total + decimalAtoms(item.maxQuantity) * decimalAtoms(item.minorPerUnit), 0n));
  if (reserved <= 0n || reserved > 9_999_999_999_999_999n) throw new Error('Invalid capability price total.');
  const metered = price.meters.filter((item) => item.providerUsdMicrosPerUnit !== undefined);
  if (metered.length !== 0 && metered.length !== price.meters.length) throw new Error('Incomplete provider pricing.');
  const providerReserved = metered.length ? charge(metered.reduce((total, item) =>
    total + decimalAtoms(item.maxQuantity) * decimalAtoms(item.providerUsdMicrosPerUnit!), 0n)) : null;
  if (providerReserved !== null && (providerReserved <= 0n || providerReserved > 9_999_999_999_999_999n)) {
    throw new Error('Invalid provider reservation.');
  }
  return { price, reserved, providerReserved };
}

/** A stopped failed video has no delivered customer unit, but the platform
 * still incurred the independently measured GPU time. Preserve overruns
 * instead of clipping to the reserved seconds. */
export function measuredFailedVideoProviderCost(value: unknown, allocatedSeconds: number) {
  const { price }=normalizeCapabilityPrice(value);
  const gpu=price.meters.find(item=>item.meter==='allocated-gpu-seconds');
  if(price.provider!=='ltx-self-hosted'||!gpu?.providerUsdMicrosPerUnit||
     !Number.isSafeInteger(allocatedSeconds)||allocatedSeconds<1||allocatedSeconds>86400)throw new Error('Video terminal meter unavailable.');
  const cost=charge(BigInt(allocatedSeconds)*scale*decimalAtoms(gpu.providerUsdMicrosPerUnit));
  if(cost<1n||cost>9_223_372_036_854_775_807n)throw new Error('Video terminal cost unavailable.');
  return cost;
}

export function normalizeCapabilityReceipt(value: unknown) {
  const receipt = capabilityReceiptSnapshot.parse(value);
  if (receipt.usage.status === 'reported') {
    receipt.usage.units.sort((a, b) => a.meter.localeCompare(b.meter));
    for (const unit of receipt.usage.units) unit.quantity = canonicalDecimal(unit.quantity);
  }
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
  let customerAtoms = 0n;
  let providerAtoms = 0n;
  const seen = new Set<string>();
  for (const unit of receipt.usage.units) {
    const rate = meters.get(unit.meter);
    if (!rate || seen.has(unit.meter) || (!price.arithmetic && unit.quantity.includes('.')) ||
      decimalAtoms(unit.quantity) > decimalAtoms(rate.maxQuantity)) {
      throw new Error('Capability usage exceeds or conflicts with the reservation.');
    }
    seen.add(unit.meter);
    customerAtoms += decimalAtoms(unit.quantity) * decimalAtoms(rate.minorPerUnit);
    if (rate.providerUsdMicrosPerUnit !== undefined) {
      providerAtoms += decimalAtoms(unit.quantity) * decimalAtoms(rate.providerUsdMicrosPerUnit);
    }
  }
  if (price.arithmetic === 'studio-video-output-v1' && (!receipt.videoReview?.resolution ||
    !receipt.usage.units.some(unit => unit.meter === 'output-clip' && unit.quantity === '1') ||
    !receipt.usage.units.some(unit => unit.meter === 'allocated-gpu-seconds' && unit.quantity !== '0'))) throw new Error('Studio output receipt incomplete.');
  const actual = charge(customerAtoms);
  if (seen.size !== meters.size || actual > reserved) throw new Error('Capability usage is incomplete.');
  return { actual, reserved, providerReserved, providerActual: providerReserved === null ? null : charge(providerAtoms) };
}

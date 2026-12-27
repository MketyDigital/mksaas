import { z } from 'zod';
import { createHash } from 'node:crypto';

const minor = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);
const text = z.string().trim().min(1).max(8_000);

export const productTerms = z.strictObject({
  legalVersion: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/),
  parties: text,
  signatorySubject: z.string().min(1).max(255),
  memberSubjects: z.array(z.string().min(1).max(255)).max(250).optional(),
  studioProjectIds: z.array(z.uuid()).min(1).max(100).optional(),
  studioUploads: z.strictObject({ totalBytes: minor.refine((value) => value !== '0'), maxFiles: z.number().int().min(1).max(1000000),
    maxFileBytes: z.number().int().min(1).max(96000000) }).optional(),
  // Explicitly negotiated large-media allowance. Legacy upload limits remain unchanged.
  studioLargeMediaUploads: z.strictObject({
    totalBytes: minor.refine(value => value !== '0'),
    maxFiles: z.number().int().min(1).max(1000000),
    maxFileBytes: z.number().int().min(1).max(30_000_000_000),
  }).optional(),
  studioPromotionPercent: z.union([z.literal(60), z.literal(70), z.literal(80)]).optional(),
  studioTrial: z.strictObject({ maxAttempts: z.number().int().min(1).max(3), maxDurationMs: z.number().int().min(1000).max(15000), modes: z.array(z.enum(['text', 'image', 'audio', 'video'])).min(1).max(4) }).optional(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  currency: z.enum(['USD', 'NGN']),
  commitmentMinor: minor,
  minimumFundingMinor: minor,
  serviceFeeMinor: minor,
  spendingLimitMinor: minor,
  providerCostLimitUsdMicros: minor.refine((value) => value !== '0').optional(),
  fundingMode: z.enum(['full_period', 'prepaid_partial']),
  engagementType: z.enum(['recurring_access', 'managed_production', 'hybrid', 'enterprise_api', 'fixed_project']),
  capabilities: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,39}$/)).max(32),
  rateVersion: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/),
  rightsAndData: text,
  serviceAndCancellation: text,
}).superRefine((terms, context) => {
  const amounts = [terms.commitmentMinor, terms.minimumFundingMinor, terms.serviceFeeMinor, terms.spendingLimitMinor];
  if (amounts.some((amount) => !/^(0|[1-9][0-9]{0,15})$/.test(amount))) return;
  const [commitment, minimum, fee, spend] = amounts.map(BigInt);
  if (terms.studioUploads && (!terms.studioProjectIds?.length || !terms.capabilities.includes('media-upload') ||
    BigInt(terms.studioUploads.totalBytes) < BigInt(terms.studioUploads.maxFileBytes))) {
    context.addIssue({ code: 'custom', message: 'Invalid Studio upload allowance.' });
  }
  if (terms.studioLargeMediaUploads && (terms.studioTrial || !terms.studioProjectIds?.length ||
      !terms.capabilities.includes('media-upload') ||
      (/^(0|[1-9][0-9]{0,15})$/.test(terms.studioLargeMediaUploads.totalBytes) &&
       BigInt(terms.studioLargeMediaUploads.totalBytes) < BigInt(terms.studioLargeMediaUploads.maxFileBytes)))) {
    context.addIssue({ code: 'custom', message: 'Invalid Studio large media allowance.' });
  }
  const providerLimit = terms.providerCostLimitUsdMicros;
  if (providerLimit !== undefined && /^(0|[1-9][0-9]{0,15})$/.test(providerLimit) &&
      (terms.currency !== 'USD' || BigInt(providerLimit) > (commitment - fee) * 10_000n)) {
    context.addIssue({ code: 'custom', message: 'Invalid USD provider cost ceiling.' });
  }
  const periodMs = Date.parse(terms.endsAt) - Date.parse(terms.startsAt);
  if (terms.studioTrial) {
    if (terms.studioPromotionPercent !== undefined || terms.currency !== 'USD' || commitment !== 0n || minimum !== 0n || fee !== 0n ||
      spend < 1n || spend > 500n || periodMs <= 0 || periodMs > 7 * 86400000 || terms.engagementType !== 'fixed_project' ||
      terms.fundingMode !== 'full_period' || terms.studioProjectIds?.length !== 1 || Boolean(terms.memberSubjects?.length) ||
      !terms.capabilities.includes('video-generation') || terms.capabilities.some(cap => !['video-generation', 'media-delivery', 'media-upload'].includes(cap)) ||
      new Set(terms.studioTrial.modes).size !== terms.studioTrial.modes.length) context.addIssue({ code: 'custom', message: 'Invalid Studio trial limits.' });
    return;
  }
  if (terms.studioPromotionPercent !== undefined && terms.currency !== 'USD') context.addIssue({ code: 'custom', message: 'Studio promotion requires USD.' });
  const allowed = (commitment - fee) * 100n / BigInt(terms.studioPromotionPercent ?? 100);
  if (!(periodMs > 0) || minimum <= fee || minimum > commitment ||
    spend > allowed || (terms.fundingMode === 'full_period' && minimum !== commitment)) {
    context.addIssue({ code: 'custom', message: 'Invalid term or funding limits.' });
  }
});

/** Legacy parser remains readable for historical agreement hashes. New offers
 * must not carry internal provider ceilings in the accepted customer terms. */
export function normalizeProductTerms(input: unknown) {
  const terms = productTerms.parse(input);
  if (terms.providerCostLimitUsdMicros !== undefined) throw new Error('Internal cost policy must be configured separately.');
  terms.capabilities = [...new Set(terms.capabilities)].sort();
  if (terms.memberSubjects) terms.memberSubjects = [...new Set(terms.memberSubjects)].sort();
  if (terms.studioProjectIds) terms.studioProjectIds = [...new Set(terms.studioProjectIds.map((id) => id.toLowerCase()))].sort();
  return { terms, hash: createHash('sha256').update(JSON.stringify(terms)).digest('hex') };
}

export function studioContractRole(terms: z.infer<typeof productTerms>, subject: string) {
  if (subject === terms.signatorySubject) return 'signatory';
  return terms.memberSubjects?.includes(subject) ? 'member' : null;
}

/** Explicit public projection, including only customer agreement fields.
 * Never spread a database row or an internal policy into a customer response. */
export function customerProductTerms(terms: z.infer<typeof productTerms>) {
  return {
    legalVersion: terms.legalVersion, parties: terms.parties, signatorySubject: terms.signatorySubject,
    memberSubjects: terms.memberSubjects, studioProjectIds: terms.studioProjectIds, studioUploads: terms.studioUploads,
    ...(terms.studioPromotionPercent === undefined ? {} : { studioPromotionPercent: terms.studioPromotionPercent }),
    ...(terms.studioTrial === undefined ? {} : { studioTrial: terms.studioTrial }),
    startsAt: terms.startsAt, endsAt: terms.endsAt,
    currency: terms.currency, commitmentMinor: terms.commitmentMinor, minimumFundingMinor: terms.minimumFundingMinor,
    serviceFeeMinor: terms.serviceFeeMinor, spendingLimitMinor: terms.spendingLimitMinor,
    fundingMode: terms.fundingMode, engagementType: terms.engagementType, capabilities: terms.capabilities,
    rateVersion: terms.rateVersion, rightsAndData: terms.rightsAndData, serviceAndCancellation: terms.serviceAndCancellation,
  };
}

export const internalProviderCostPolicy = z.strictObject({
  limitUsdMicros: minor.refine((value) => value !== '0'),
  approvedBy: z.string().min(1).max(255),
  approvedAt: z.iso.datetime(),
  termsSha256: z.string().regex(/^[a-f0-9]{64}$/),
});


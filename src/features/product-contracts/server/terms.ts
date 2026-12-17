import { z } from 'zod';
import { createHash } from 'node:crypto';

const minor = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);
const text = z.string().trim().min(1).max(8_000);

export const productTerms = z.strictObject({
  legalVersion: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/),
  parties: text,
  signatorySubject: z.string().min(1).max(255),
  memberSubjects: z.array(z.string().min(1).max(255)).max(250).optional(),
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
  const providerLimit = terms.providerCostLimitUsdMicros;
  if (providerLimit !== undefined && /^(0|[1-9][0-9]{0,15})$/.test(providerLimit) &&
      (terms.currency !== 'USD' || BigInt(providerLimit) > (commitment - fee) * 10_000n)) {
    context.addIssue({ code: 'custom', message: 'Invalid USD provider cost ceiling.' });
  }
  if (!(Date.parse(terms.startsAt) < Date.parse(terms.endsAt)) || minimum <= fee || minimum > commitment ||
    spend > commitment - fee || (terms.fundingMode === 'full_period' && minimum !== commitment)) {
    context.addIssue({ code: 'custom', message: 'Invalid term or funding limits.' });
  }
});

export function normalizeProductTerms(input: unknown) {
  const terms = productTerms.parse(input);
  terms.capabilities = [...new Set(terms.capabilities)].sort();
  if (terms.memberSubjects) terms.memberSubjects = [...new Set(terms.memberSubjects)].sort();
  return { terms, hash: createHash('sha256').update(JSON.stringify(terms)).digest('hex') };
}

export function studioContractRole(terms: z.infer<typeof productTerms>, subject: string) {
  if (subject === terms.signatorySubject) return 'signatory';
  return terms.memberSubjects?.includes(subject) ? 'member' : null;
}

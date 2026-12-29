import { and, eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { createNowPaymentsBillingAdapter } from '@/features/billing/gateways/nowpayments';
import { startProductContractCheckout } from '@/features/product-contracts/server/payment';
import { createProductContractService } from '@/features/product-contracts/server/service';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { customerProductTerms, productTerms, studioContractRole } from '@/features/product-contracts/server/terms';
import { withRequestDatabase } from '@/shared/db/request';
import { externalIdentities, productContracts, productEngagements, tenantMemberships } from '@/shared/db/schema';
import { getSessionByToken } from '@/shared/lib/auth/repository';

const target = { engagementId: z.uuid(), contractId: z.uuid() };
const query = z.object(target);
const command = z.discriminatedUnion('operation', [
  z.strictObject({ ...target, operation: z.enum(['accept', 'reject']), hash: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ ...target, operation: z.literal('checkout'), amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/) }),
]);
const headers = { 'Cache-Control': 'no-store' };
const unavailable = () => Response.json({ error: 'Contract unavailable.' }, { status: 404, headers });

async function access(request: NextRequest, input: z.infer<typeof query>, operation?: z.infer<typeof command>) {
  const token = request.cookies.get(studioCookie)?.value;
  if (!token || request.nextUrl.origin !== studioOrigin || process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true') return unavailable();
  return withRequestDatabase(async (database) => {
    const session = await getSessionByToken(token, database, 'studio');
    if (!session) return unavailable();
    const rows = await database.select({ engagement: productEngagements, contract: productContracts, subject: externalIdentities.subject })
      .from(productEngagements)
      .innerJoin(productContracts, eq(productContracts.engagementId, productEngagements.id))
      .innerJoin(tenantMemberships, and(eq(tenantMemberships.tenantId, productEngagements.tenantId), eq(tenantMemberships.userId, session.user.id)))
      .innerJoin(externalIdentities, and(eq(externalIdentities.userId, session.user.id), eq(externalIdentities.provider, 'zitadel')))
      .where(and(eq(productEngagements.id, input.engagementId), eq(productEngagements.productKey, 'studio'), eq(productContracts.id, input.contractId))).limit(2);
    const [row] = rows;
    if (rows.length !== 1 || !row || row.contract.status === 'draft') return unavailable();
    const terms = productTerms.parse(row.contract.terms);
    // An unaccepted legacy offer containing internal cost data must be reissued.
    if (row.contract.status === 'offered' && terms.providerCostLimitUsdMicros !== undefined) return unavailable();
    const role = studioContractRole(terms, row.subject);
    if (!role || (role !== 'signatory' && operation)) return unavailable();
    const scope = { tenantId: row.engagement.tenantId, engagementId: row.engagement.id, productKey: 'studio' as const };
    const service = createProductContractService(database);
    if (!operation) {
      const entitlement = await service.access(scope, input.contractId);
      if (role === 'member') return entitlement ? Response.json({ entitlement }, { headers }) : unavailable();
      return Response.json({ version: row.contract.version, termsHash: row.contract.termsSha256,
        status: row.contract.status, terms: customerProductTerms(terms), entitlement }, { headers });
    }
    try {
      if (operation.operation === 'checkout') {
        const apiKey = process.env.NOWPAYMENTS_API_KEY;
        const ipnSecret = process.env.NOWPAYMENTS_IPN_SECRET;
        if (process.env.MKETY_STUDIO_CHECKOUT_ENABLED !== 'true' || !apiKey || !ipnSecret) {
          return Response.json({ error: 'Checkout unavailable.' }, { status: 503, headers });
        }
        const adapter = createNowPaymentsBillingAdapter({ apiKey, ipnSecret });
        return Response.json(await startProductContractCheckout(database, scope, input.contractId,
          BigInt(operation.amountMinor), adapter, studioOrigin), { headers });
      }
      await service.respond(scope, input.contractId, row.subject, operation.hash, operation.operation === 'accept');
      return Response.json({ ok: true }, { headers });
    } catch {
      return Response.json({ error: 'Contract action could not be completed.' }, { status: 409, headers });
    }
  });
}

export async function GET(request: NextRequest) {
  const input = query.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  return input.success ? access(request, input.data) : unavailable();
}

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== studioOrigin) return unavailable();
  const input = command.safeParse(await request.json().catch(() => null));
  return input.success ? access(request, input.data, input.data) : unavailable();
}

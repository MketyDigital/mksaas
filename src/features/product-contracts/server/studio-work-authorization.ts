import { and, eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';

import type { Database } from '@/shared/db';
import { externalIdentities, productContracts, productEngagements, projects, tenantMemberships } from '@/shared/db/schema';
import type { ArtifactScope } from '@/shared/infrastructure/private-artifacts';
import { getSessionByToken } from '@/shared/lib/auth/repository';

import type { ContractScope } from './service';
import { createStudioArtifactRightsService, type StudioDerivedReuse } from './studio-artifact-rights';
import { studioCookie, studioOrigin } from './studio-identity';
import { productTerms, studioContractRole } from './terms';

export type StudioWorkAuthorization = {
  contract: ContractScope;
  contractId: string;
  scope: ArtifactScope;
  capability: string;
  rateVersion: string;
  artifactIds: readonly string[];
  derivedResult?: StudioDerivedReuse & { artifactId: string };
};
export type StudioWorkAuthorizer = (input: StudioWorkAuthorization) => Promise<void>;

/** Server-only boundary; never derive artifact rights from customer claims.
 * Media defaults to the persisted, Ops-reviewed revision/rights/retention verifier.
 * Historical unbound agreements cannot run work.
 */
export function createStudioWorkAuthorizer(input: {
  database: Database;
  request: NextRequest;
  authorizeArtifact?: (scope: ArtifactScope, artifactId: string, userId: string, contractId: string,
    capability: string, termsSha256: string) => Promise<boolean>;
}): StudioWorkAuthorizer {
  return async ({ contract, contractId, scope, capability, rateVersion, artifactIds, derivedResult }) => {
    const unavailable = () => new Error('Studio work authorization unavailable.');
    const { request, database } = input;
    const token = request.cookies.get(studioCookie)?.value;
    if (process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true' || !token ||
      request.nextUrl.origin !== studioOrigin || (request.headers.get('origin') !== studioOrigin &&
        !(request.method === 'GET' && request.nextUrl.pathname === '/api/studio/media/range' && capability === 'media-delivery' &&
          !request.headers.get('origin') && request.headers.get('sec-fetch-site') === 'same-origin')) ||
      contract.productKey !== 'studio' || scope.product !== 'studio' || scope.tenantId !== contract.tenantId) {
      throw unavailable();
    }
    const session = await getSessionByToken(token, database, 'studio');
    if (!session) throw unavailable();
    const rows = await database.select({ contract: productContracts, subject: externalIdentities.subject })
      .from(productEngagements)
      .innerJoin(productContracts, eq(productContracts.engagementId, productEngagements.id))
      .innerJoin(tenantMemberships, and(eq(tenantMemberships.tenantId, productEngagements.tenantId),
        eq(tenantMemberships.userId, session.user.id)))
      .innerJoin(externalIdentities, and(eq(externalIdentities.userId, session.user.id), eq(externalIdentities.provider, 'zitadel')))
      .innerJoin(projects, and(eq(projects.tenantId, productEngagements.tenantId), eq(projects.id, scope.projectId)))
      .where(and(eq(productEngagements.id, contract.engagementId), eq(productEngagements.tenantId, contract.tenantId),
        eq(productEngagements.productKey, 'studio'), eq(productContracts.id, contractId))).limit(2);
    const [row] = rows;
    const now = new Date();
    if (rows.length !== 1 || !row || row.contract.status !== 'active' || !row.contract.acceptedAt ||
      !row.contract.provisionedAt || row.contract.startsAt > now || row.contract.endsAt <= now) throw unavailable();
    const terms = productTerms.safeParse(row.contract.terms);
    if (!terms.success || !studioContractRole(terms.data, row.subject) ||
      !terms.data.studioProjectIds?.includes(scope.projectId) ||
      !terms.data.capabilities.includes(capability) || terms.data.rateVersion !== rateVersion) throw unavailable();
    for (const artifactId of new Set(artifactIds)) {
      const allowed = input.authorizeArtifact
        ? await input.authorizeArtifact(scope, artifactId, session.user.id, contractId, capability, row.contract.termsSha256)
        : await (async () => {
          const rights = createStudioArtifactRightsService(database);
          const use = { scope, artifactId, contractId, capability, termsSha256: row.contract.termsSha256 };
          return derivedResult?.artifactId === artifactId
            ? rights.canReuseDerived(use, derivedResult) : rights.canUse(use);
        })();
      if (!allowed) throw unavailable();
    }
  };
}

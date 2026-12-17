import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { privateArtifactRevisions, productContracts, productEngagements, studioArtifactRights } from '@/shared/db/schema';
import type { ArtifactScope } from '@/shared/infrastructure/private-artifacts';

import type { ContractScope } from './service';
import { productTerms } from './terms';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const capabilities = z.array(z.string().regex(/^[a-z][a-z0-9-]{0,39}$/)).min(1).max(32);
const target = z.strictObject({
  contractId: z.uuid(), artifactId: z.uuid(), projectId: z.uuid(),
});
const approval = target.extend({
  revisionId: z.uuid(), sha256: digest, capabilities,
  rightsUntil: z.iso.datetime(), retainUntil: z.iso.datetime(),
  evidenceRef: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,159}$/),
});

function artifactScope(scope: ArtifactScope, artifactId: string) {
  return and(eq(privateArtifactRevisions.artifactId, artifactId),
    eq(privateArtifactRevisions.tenantId, scope.tenantId), eq(privateArtifactRevisions.projectId, scope.projectId),
    eq(privateArtifactRevisions.product, 'studio'), isNotNull(privateArtifactRevisions.readyAt));
}

/** Trusted server-only service. Approval/revocation callers must authenticate Ops.
 * Evidence references identify reviewed records, not proof supplied by a customer.
 */
export function createStudioArtifactRightsService(database: Database) {
  return {
    async approve(contract: ContractScope, actor: string, raw: unknown, now = new Date()) {
      const input = approval.parse(raw);
      if (contract.productKey !== 'studio' || !actor) throw new Error('Studio artifact approval unavailable.');
      return database.transaction(async (tx) => {
        const [row] = await tx.select({ contract: productContracts }).from(productContracts)
          .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
          .where(and(eq(productContracts.id, input.contractId), eq(productEngagements.id, contract.engagementId),
            eq(productEngagements.tenantId, contract.tenantId), eq(productEngagements.productKey, 'studio'))).for('update');
        if (!row || row.contract.status !== 'active' || !row.contract.acceptedAt || !row.contract.provisionedAt ||
          row.contract.startsAt > now || row.contract.endsAt <= now) throw new Error('Studio artifact agreement unavailable.');
        const terms = productTerms.parse(row.contract.terms);
        const rightsUntil = new Date(input.rightsUntil);
        const retainUntil = new Date(input.retainUntil);
        if (!terms.studioProjectIds?.includes(input.projectId) ||
          input.capabilities.some((capability) => !terms.capabilities.includes(capability)) ||
          rightsUntil <= now || rightsUntil > row.contract.endsAt || retainUntil <= now) {
          throw new Error('Studio artifact approval exceeds agreement or retention.');
        }
        const scope = { product: 'studio' as const, tenantId: contract.tenantId, projectId: input.projectId };
        const [artifact] = await tx.select().from(privateArtifactRevisions)
          .where(artifactScope(scope, input.artifactId)).for('update');
        if (!artifact || artifact.revisionId !== input.revisionId || artifact.sha256 !== input.sha256) {
          throw new Error('Studio artifact revision unavailable.');
        }
        const [grant] = await tx.insert(studioArtifactRights).values({
          artifactId: artifact.artifactId, contractId: row.contract.id, revisionId: artifact.revisionId,
          sha256: artifact.sha256, termsSha256: row.contract.termsSha256,
          capabilities: [...new Set(input.capabilities)].sort(), rightsUntil, retainUntil,
          evidenceRef: input.evidenceRef, approvedBy: actor, approvedAt: now,
        }).onConflictDoNothing({ target: [studioArtifactRights.artifactId, studioArtifactRights.contractId] })
          .returning({ id: studioArtifactRights.id });
        if (!grant) throw new Error('Studio artifact grant already exists; review separately.');
      });
    },
    async revoke(contract: ContractScope, actor: string, raw: unknown, now = new Date()) {
      const input = target.parse(raw);
      if (contract.productKey !== 'studio' || !actor) throw new Error('Studio artifact revocation unavailable.');
      return database.transaction(async (tx) => {
        const [row] = await tx.select({ id: studioArtifactRights.id }).from(studioArtifactRights)
          .innerJoin(privateArtifactRevisions, eq(privateArtifactRevisions.artifactId, studioArtifactRights.artifactId))
          .innerJoin(productContracts, eq(productContracts.id, studioArtifactRights.contractId))
          .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
          .where(and(eq(studioArtifactRights.contractId, input.contractId), eq(productEngagements.id, contract.engagementId),
            eq(productEngagements.tenantId, contract.tenantId), eq(productEngagements.productKey, 'studio'),
            eq(privateArtifactRevisions.artifactId, input.artifactId), eq(privateArtifactRevisions.product, 'studio'),
            eq(privateArtifactRevisions.tenantId, contract.tenantId), eq(privateArtifactRevisions.projectId, input.projectId)))
          .for('update');
        if (!row) throw new Error('Studio artifact grant unavailable.');
        await tx.update(studioArtifactRights).set({ revokedBy: actor, revokedAt: now })
          .where(and(eq(studioArtifactRights.id, row.id), isNull(studioArtifactRights.revokedAt)));
      });
    },
    /** Called after session/seat/project authorization. Never return grant metadata to clients. */
    async canUse(input: { scope: ArtifactScope; artifactId: string; contractId: string; capability: string; termsSha256: string }, now = new Date()) {
      if (input.scope.product !== 'studio' || !z.uuid().safeParse(input.artifactId).success ||
        !z.uuid().safeParse(input.contractId).success || !digest.safeParse(input.termsSha256).success) return false;
      const [row] = await database.select({ artifact: privateArtifactRevisions, grant: studioArtifactRights })
        .from(studioArtifactRights)
        .innerJoin(privateArtifactRevisions, eq(privateArtifactRevisions.artifactId, studioArtifactRights.artifactId))
        .where(and(artifactScope(input.scope, input.artifactId), eq(studioArtifactRights.contractId, input.contractId),
          isNull(studioArtifactRights.revokedAt))).limit(1);
      if (!row?.grant || !row.artifact) return false;
      const { artifact, grant } = row;
      const allowed = capabilities.safeParse(grant.capabilities);
      return allowed.success && allowed.data.includes(input.capability) && grant.revisionId === artifact.revisionId &&
        grant.sha256 === artifact.sha256 && grant.termsSha256 === input.termsSha256 &&
        grant.approvedAt <= now && grant.rightsUntil > now && grant.retainUntil > now;
    },
  };
}

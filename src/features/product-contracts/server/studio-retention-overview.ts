import { eq, sql } from 'drizzle-orm';

import type { Database } from '@/shared/db';
import { privateArtifactRevisions, studioArtifactRights } from '@/shared/db/schema';

/** Ops-only retention review, not deletion authorization. A revision can have
 * multiple agreement grants, and a derived artifact may inherit source rights.
 * No object is deleted or marked unreadable by this report.
 */
export async function readStudioRetentionOverview(database: Pick<Database, 'select'>, now = new Date()) {
  const at = now.toISOString();
  const revisions = database.select({
    artifactId: privateArtifactRevisions.artifactId,
    requestKey: privateArtifactRevisions.idempotencyKey,
    retiredAt: privateArtifactRevisions.retiredAt,
    storageDeleteAcceptedAt: privateArtifactRevisions.storageDeleteAcceptedAt,
    grantCount: sql<string>`count(${studioArtifactRights.id})::text`.as('grant_count'),
    latestRetention: sql<Date | null>`max(${studioArtifactRights.retainUntil})`.as('latest_retention'),
    revokedCount: sql<string>`count(*) filter (where ${studioArtifactRights.revokedAt} is not null)::text`.as('revoked_count'),
    expiredRightsCount: sql<string>`count(*) filter (where ${studioArtifactRights.rightsUntil} <= ${at}::timestamptz)::text`.as('expired_rights_count'),
  }).from(privateArtifactRevisions)
    .leftJoin(studioArtifactRights, eq(studioArtifactRights.artifactId, privateArtifactRevisions.artifactId))
    .where(eq(privateArtifactRevisions.product, 'studio'))
    .groupBy(privateArtifactRevisions.artifactId, privateArtifactRevisions.idempotencyKey).as('studio_retention');
  const [result] = await database.select({
    totalRevisions: sql<string>`count(*)::text`,
    retiredRevisions: sql<string>`count(*) filter (where ${revisions.retiredAt} is not null)::text`,
    storageDeleteAccepted: sql<string>`count(*) filter (where ${revisions.storageDeleteAcceptedAt} is not null)::text`,
    unreviewedRevisions: sql<string>`count(*) filter (where ${revisions.grantCount} = '0')::text`,
    derivedRevisions: sql<string>`count(*) filter (where ${revisions.requestKey} like 'derived-result:%')::text`,
    directRetentionReview: sql<string>`count(*) filter (where ${revisions.grantCount} <> '0'
      and ${revisions.latestRetention} <= ${at}::timestamptz and ${revisions.requestKey} not like 'derived-result:%')::text`,
    revokedGrants: sql<string>`coalesce(sum(${revisions.revokedCount}::numeric), 0)::text`,
    expiredRightsGrants: sql<string>`coalesce(sum(${revisions.expiredRightsCount}::numeric), 0)::text`,
  }).from(revisions);
  return result;
}

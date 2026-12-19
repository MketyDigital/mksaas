import { and, eq, isNotNull, isNull, like, sql } from 'drizzle-orm';

import type { Database } from '@/shared/db';
import { privateArtifactRevisions as revisions } from '@/shared/db/schema/private-artifact-revisions';

import { CLIENT_UPLOAD_KEY_PREFIX, type PrivateArtifactIndex } from './private-artifact-content';
import type { ArtifactScope, PrivateArtifact } from './private-artifacts';

type IndexDatabase = Pick<Database, 'insert' | 'select' | 'update'>;

function scopeFilter(scope: ArtifactScope) {
  return and(
    eq(revisions.tenantId, scope.tenantId),
    eq(revisions.projectId, scope.projectId),
    eq(revisions.product, scope.product),
    isNull(revisions.retiredAt),
  );
}

function descriptor(row: typeof revisions.$inferSelect): PrivateArtifact {
  return {
    revision: {
      product: row.product,
      tenantId: row.tenantId,
      projectId: row.projectId,
      artifactId: row.artifactId,
      revisionId: row.revisionId,
    },
    storage: row.storage,
    sha256: row.sha256,
    byteLength: row.byteLength,
    contentType: row.contentType,
  };
}

/** Requires caller-authorized project scope and an existing request database context. */
export function createPostgresArtifactIndex(
  db: IndexDatabase,
): PrivateArtifactIndex & Pick<import('./private-artifact-uploads').PrivateArtifactUploadIndex, 'findUpload'> & {
  findReadyByRequest(scope: ArtifactScope, requestKey: string, signal: AbortSignal): Promise<PrivateArtifact | null>;
} {
  return {
    async findReadyByRequest(scope: ArtifactScope, requestKey: string, signal: AbortSignal) {
      signal.throwIfAborted();
      const [row] = await db.select().from(revisions)
        .where(and(scopeFilter(scope), eq(revisions.idempotencyKey, requestKey), isNotNull(revisions.readyAt)))
        .limit(1);
      signal.throwIfAborted();
      return row ? descriptor(row) : null;
    },
    async findUpload(scope, artifactId, signal) {
      signal.throwIfAborted();
      const [row] = await db
        .select()
        .from(revisions)
        .where(
          and(
            scopeFilter(scope),
            eq(revisions.artifactId, artifactId),
            like(revisions.idempotencyKey, CLIENT_UPLOAD_KEY_PREFIX + '%'),
          ),
        )
        .limit(1);
      signal.throwIfAborted();
      return row ? descriptor(row) : null;
    },
    async findReady(scope, artifactId, signal) {
      signal.throwIfAborted();
      const [row] = await db
        .select()
        .from(revisions)
        .where(and(scopeFilter(scope), eq(revisions.artifactId, artifactId), isNotNull(revisions.readyAt)))
        .limit(1);
      signal.throwIfAborted();
      return row ? descriptor(row) : null;
    },

    async reserveOutput(scope, metadata, signal) {
      signal.throwIfAborted();
      const { tenantId, projectId, product, idempotencyKey } = scope;
      const [created] = await db
        .insert(revisions)
        .values({ tenantId, projectId, product, idempotencyKey, ...metadata })
        .onConflictDoNothing({
          target: [revisions.tenantId, revisions.projectId, revisions.product, revisions.idempotencyKey],
        })
        .returning();
      const [row] = created
        ? [created]
        : await db
            .select()
            .from(revisions)
            .where(and(scopeFilter(scope), eq(revisions.idempotencyKey, idempotencyKey)))
            .limit(1);
      signal.throwIfAborted();
      if (
        !row ||
        row.sha256 !== metadata.sha256 ||
        row.byteLength !== metadata.byteLength ||
        row.contentType !== metadata.contentType
      ) {
        throw new Error('Private artifact reservation conflicts with the prior request.');
      }
      return descriptor(row);
    },

    async markReady(artifact, signal) {
      signal.throwIfAborted();
      const [row] = await db
        .update(revisions)
        .set({
          readyAt: sql`coalesce(${revisions.readyAt}, now())`,
        })
        .where(
          and(
            scopeFilter(artifact.revision),
            eq(revisions.artifactId, artifact.revision.artifactId),
            eq(revisions.revisionId, artifact.revision.revisionId),
            eq(revisions.storage, artifact.storage),
            eq(revisions.sha256, artifact.sha256),
            eq(revisions.byteLength, artifact.byteLength),
            eq(revisions.contentType, artifact.contentType),
          ),
        )
        .returning({ id: revisions.artifactId });
      if (!row) throw new Error('Verified private artifact revision is unavailable.');
    },
  };
}

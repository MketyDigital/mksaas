import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { workspaceBuilderRevisions as revisions } from '@/shared/db/schema';
import type { BuilderFile, BuilderPatch } from '../workspaces/ai/builder-revision';
import { applyBuilderPatch, createBuilderRevision } from '../workspaces/ai/builder-revision';
import { verifyBuilderRevision } from '../workspaces/ai/builder-export';

type Scope = { tenantId: string; projectId: string; userId: string };
const MAX_REVISIONS = 50;

/** Internal only: caller must reauthorize project membership and workspace.ai.
 * Scope comes from server access, never a client payload. An expected revision
 * ID prevents ABA conflicts even if a later revision restores earlier content. */
export function createWorkspaceBuilderStore(database: Database, scope: Scope) {
  const owned = and(eq(revisions.tenantId, scope.tenantId), eq(revisions.projectId, scope.projectId), eq(revisions.userId, scope.userId));
  async function latest() {
    const [row] = await database.select().from(revisions).where(owned).orderBy(desc(revisions.ordinal)).limit(1);
    return row ?? null;
  }
  async function verified(row: typeof revisions.$inferSelect) {
    return { ...row, manifest: await verifyBuilderRevision(row.manifest, row.sha256) };
  }
  async function append(ordinal: number, manifest: Awaited<ReturnType<typeof createBuilderRevision>>) {
    if (ordinal > MAX_REVISIONS) throw new Error('Builder history limit reached.');
    const [row] = await database.insert(revisions).values({ ...scope, ordinal, manifest, sha256: manifest.sha256 })
      .onConflictDoNothing({ target: [revisions.tenantId, revisions.projectId, revisions.userId, revisions.ordinal] }).returning();
    if (!row) throw new Error('Stale builder revision.');
    return verified(row);
  }
  return {
    async create(files: readonly BuilderFile[]) {
      return append(1, await createBuilderRevision(files));
    },
    async head() {
      const row = await latest();
      return row ? verified(row) : null;
    },
    async list() {
      return database.select({ id: revisions.id, ordinal: revisions.ordinal, sha256: revisions.sha256, createdAt: revisions.createdAt })
        .from(revisions).where(owned).orderBy(desc(revisions.ordinal)).limit(MAX_REVISIONS);
    },
    async read(revisionId: string) {
      const [row] = await database.select().from(revisions).where(and(owned, eq(revisions.id, z.uuid().parse(revisionId))));
      return row ? verified(row) : null;
    },
    async patch(expectedId: string, expectedDigest: string, changes: readonly BuilderPatch[]) {
      const row = await latest();
      if (!row || row.id !== z.uuid().parse(expectedId) || row.sha256 !== expectedDigest) throw new Error('Stale builder revision.');
      const base = await verified(row);
      const manifest = await applyBuilderPatch(base.manifest, expectedDigest, changes);
      return append(row.ordinal + 1, manifest);
    },
  };
}

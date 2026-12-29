import { and, eq, sql } from 'drizzle-orm';

import type { Database } from '@/shared/db';
import { videoIndexCache } from '@/shared/db/schema';

import { indexCacheKey, videoIndexScopeSchema } from './video-index-lifecycle';
import type { VideoIndexRecordState } from './video-index-lifecycle';

const nextStates: Record<VideoIndexRecordState['state'], readonly string[]> = {
  dispatching: ['pending','reconcile'], pending: ['completed','failed'], completed: [], failed: [], reconcile: [],
};
/** Internal store; caller must authorize source and contract before constructing.
 * No public endpoint or provider dispatch authority. */
export async function createVideoIndexStore(database: Database, rawScope: unknown) {
  const scope = videoIndexScopeSchema.parse(rawScope);
  const key = await indexCacheKey(scope);
  const owned = and(eq(videoIndexCache.key, key), eq(videoIndexCache.tenantId, scope.tenantId),
    eq(videoIndexCache.projectId, scope.projectId), sql`${videoIndexCache.scope} = ${JSON.stringify(scope)}::jsonb`);
  const assertKey = (candidate: string) => { if (candidate !== key) throw new Error('Index cache scope mismatch.'); };
  return {
    async read(candidate: string) {
      assertKey(candidate);
      const [row] = await database.select({ state: videoIndexCache.state }).from(videoIndexCache).where(owned);
      return row?.state ?? null;
    },
    async claim(candidate: string) {
      assertKey(candidate);
      const rows = await database.insert(videoIndexCache).values({ key, tenantId: scope.tenantId, projectId: scope.projectId, scope, state: { state: 'dispatching' } }).onConflictDoNothing().returning({ key: videoIndexCache.key });
      return rows.length === 1;
    },
    async transition(candidate: string, expected: VideoIndexRecordState, next: VideoIndexRecordState) {
      assertKey(candidate);
      if (!nextStates[expected.state].includes(next.state) || (expected.providerId && expected.providerId !== next.providerId)) throw new Error('Invalid index transition.');
      const rows = await database.update(videoIndexCache).set({ state: next, updatedAt: new Date() }).where(and(owned,
        sql`${videoIndexCache.state} = ${JSON.stringify(expected)}::jsonb`)).returning({ key: videoIndexCache.key });
      if (rows.length !== 1) throw new Error('Stale index transition.');
    },
  };
}

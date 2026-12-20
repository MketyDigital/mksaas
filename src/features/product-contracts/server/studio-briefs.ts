import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { studioBriefs, users } from '@/shared/db/schema';

export const studioBriefInput = z.strictObject({
  requestKey: z.uuid(), title: z.string().trim().min(1).max(160), summary: z.string().trim().min(1).max(4000),
  deliverables: z.string().trim().min(1).max(2000), timeline: z.string().trim().max(160),
});
const projection = { id: studioBriefs.id, title: studioBriefs.title, summary: studioBriefs.summary,
  deliverables: studioBriefs.deliverables, timeline: studioBriefs.timeline, status: studioBriefs.status, createdAt: studioBriefs.createdAt };

/** Intake belongs to the existing Studio identity, not a client-selected tenant.
 * It does not provision seats, funding, provider access, storage or a job. */
export function createStudioBriefStore(database: Database, userId: string) {
  return {
    list: () => database.select(projection).from(studioBriefs).where(eq(studioBriefs.userId, userId))
      .orderBy(desc(studioBriefs.createdAt), desc(studioBriefs.id)).limit(50),
    submit(raw: unknown) {
      const input = studioBriefInput.parse(raw);
      return database.transaction(async (tx) => {
        const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
        if (!user) throw new Error('Studio brief unavailable.');
        const [prior] = await tx.select(projection).from(studioBriefs).where(and(eq(studioBriefs.userId, userId),
          eq(studioBriefs.requestKey, input.requestKey)));
        if (prior) {
          if (prior.title !== input.title || prior.summary !== input.summary || prior.deliverables !== input.deliverables ||
            prior.timeline !== input.timeline) throw new Error('Studio brief operation conflict.');
          return prior;
        }
        const [recent] = await tx.select({ count: sql<string>`count(*)::text` }).from(studioBriefs)
          .where(and(eq(studioBriefs.userId, userId), gte(studioBriefs.createdAt, sql`clock_timestamp() - interval '24 hours'`)));
        if (BigInt(recent!.count) >= 3n) throw new Error('Studio brief submission limit reached.');
        const [created] = await tx.insert(studioBriefs).values({ ...input, userId }).returning(projection);
        return created!;
      });
    },
  };
}

/** Called only after platform operator authorization. Review is not approval. */
export async function reviewStudioBrief(database: Database, actor: string, id: string, action: 'review' | 'close', now = new Date()) {
  if (!actor || !z.uuid().safeParse(id).success || !['review', 'close'].includes(action)) throw new Error('Studio brief review unavailable.');
  const [updated] = await database.update(studioBriefs).set(action === 'review'
    ? { status: 'reviewed', reviewedBy: actor, reviewedAt: now }
    : { status: 'closed', closedBy: actor, closedAt: now })
    .where(and(eq(studioBriefs.id, id), eq(studioBriefs.status, action === 'review' ? 'submitted' : 'reviewed')))
    .returning({ id: studioBriefs.id });
  if (!updated) throw new Error('Studio brief transition unavailable.');
}

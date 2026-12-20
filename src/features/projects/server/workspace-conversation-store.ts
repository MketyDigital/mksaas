import { and, desc, eq, lt } from 'drizzle-orm';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { workspaceConversations as conversations, workspaceConversationTurns as turns } from '@/shared/db/schema';

type Scope = { tenantId: string; projectId: string; userId: string };
const id = z.uuid();
const operation = z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/);
const beginInput = z.strictObject({
  operationKey: operation,
  mode: z.enum(['chat', 'prototype']),
  prompt: z.string().trim().min(1).max(4000),
});
const answerInput = z.string().trim().min(1).max(32000);
const citationInput = z.array(z.strictObject({
  url: z.string().max(2048).refine((value) => {
    try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; }
    catch { return false; }
  }),
  title: z.string().max(500).optional(),
})).max(100);


/**
 * Internal persistence only. The caller must reauthorize project membership,
 * identity and workspace.ai before constructing this service. Never use scope
 * from a client body. Neither a stored turn nor its status is billing evidence.
 * Only a newly created pending turn may proceed to commercial admission.
 */
export function createWorkspaceConversationStore(database: Database, scope: Scope) {
  const owner = and(eq(conversations.tenantId, scope.tenantId), eq(conversations.projectId, scope.projectId),
    eq(conversations.userId, scope.userId));
  const owned = (conversationId: string) => and(owner, eq(conversations.id, id.parse(conversationId)));
  return {
    async create(title: string) {
      const [conversation] = await database.insert(conversations).values({
        ...scope, title: z.string().trim().min(1).max(160).parse(title),
      }).returning();
      return conversation!;
    },
    async list() {
      return database.select().from(conversations).where(owner)
        .orderBy(desc(conversations.updatedAt), desc(conversations.id)).limit(50);
    },
    async read(conversationId: string, beforeOrdinal?: number) {
      const [conversation] = await database.select().from(conversations).where(owned(conversationId));
      if (!conversation) return null;
      const before = beforeOrdinal === undefined ? undefined : lt(turns.ordinal, z.number().int().positive().parse(beforeOrdinal));
      const recent = await database.select().from(turns)
        .where(and(eq(turns.conversationId, conversation.id), before))
        .orderBy(desc(turns.ordinal)).limit(51);
      const page = recent.slice(0, 50);
      return { conversation, turns: page.reverse(), nextBeforeOrdinal: recent.length > 50 ? page[0]!.ordinal : null };
    },
    async begin(conversationId: string, raw: unknown) {
      const input = beginInput.parse(raw);
      return database.transaction(async (tx) => {
        const [conversation] = await tx.select().from(conversations).where(owned(conversationId)).for('update');
        if (!conversation) return null;
        const [existing] = await tx.select().from(turns).where(and(
          eq(turns.conversationId, conversation.id), eq(turns.operationKey, input.operationKey),
        ));
        if (existing) {
          if (existing.mode !== input.mode || existing.prompt !== input.prompt) throw new Error('Conversation operation conflict.');
          return { created: false, turn: existing };
        }
        const [pending] = await tx.select({ id: turns.id }).from(turns).where(and(
          eq(turns.conversationId, conversation.id), eq(turns.status, 'pending'),
        )).limit(1);
        if (pending) throw new Error('A conversation turn is still pending.');
        const [turn] = await tx.insert(turns).values({
          conversationId: conversation.id, ordinal: conversation.nextTurn, ...input,
        }).returning();
        await tx.update(conversations).set({ nextTurn: conversation.nextTurn + 1, updatedAt: new Date() })
          .where(eq(conversations.id, conversation.id));
        return { created: true, turn: turn! };
      });
    },
    // Call only after the runtime has finished and returned its final answer.
    async complete(conversationId: string, operationKey: string, answer: string, citations: unknown = []) {
      return finish(conversationId, operationKey, 'completed', answerInput.parse(answer), citationInput.parse(citations));
    },
    // Call only after dispatch has ended or a separate recovery owner has
    // resolved the in-flight state. This does NOT release any commercial hold.
    async interrupt(conversationId: string, operationKey: string) {
      return finish(conversationId, operationKey, 'interrupted', null, []);
    },
  };

  async function finish(conversationId: string, operationKey: string, status: 'completed' | 'interrupted', answer: string | null, citations: Array<{ url: string; title?: string }>) {
    const key = operation.parse(operationKey);
    return database.transaction(async (tx) => {
      const [conversation] = await tx.select().from(conversations).where(owned(conversationId)).for('update');
      if (!conversation) return null;
      const [turn] = await tx.select().from(turns).where(and(
        eq(turns.conversationId, conversation.id), eq(turns.operationKey, key),
      ));
      if (!turn) return null;
      if (turn.status !== 'pending') {
        if (turn.status !== status || turn.answer !== answer || JSON.stringify(turn.citations.map(({ url, title }) => [url, title])) !== JSON.stringify(citations.map(({ url, title }) => [url, title]))) throw new Error('Conversation turn already finalized.');
        return turn;
      }
      const now = new Date();
      const [finished] = await tx.update(turns).set({ status, answer, citations, finishedAt: now })
        .where(eq(turns.id, turn.id)).returning();
      await tx.update(conversations).set({ updatedAt: now }).where(eq(conversations.id, conversation.id));
      return finished!;
    });
  }
}

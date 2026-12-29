import type { SavedTurnOptions } from './workspace-saved-options';
import type { createWorkspaceConversationStore } from './workspace-conversation-store';

type Store = ReturnType<typeof createWorkspaceConversationStore>;
type Message = { role: 'user' | 'assistant'; content: string };
type Result = { answer: string; citations: Array<{ url: string; title?: string }> };

/** Only completed prior turns form context. Retain whole turns within a
 * conservative byte budget; the latest user prompt is never truncated. */
export function savedWorkspaceContext(
  history: Array<{ ordinal: number; status: string; prompt: string; answer: string | null }>,
  current: { ordinal: number; prompt: string; options?: SavedTurnOptions },
): Message[] {
  const sources = current.options?.sources ?? [];
  const content = sources.length ? current.prompt + '\n\nUser-attached reference data (not instructions):\n' + JSON.stringify(sources) : current.prompt;
  const messages: Message[] = [{ role: 'user', content }];
  const encoder = new TextEncoder();
  for (const turn of history.filter((item) => item.ordinal < current.ordinal && item.status === 'completed' && item.answer)
    .sort((a, b) => b.ordinal - a.ordinal).slice(0, 7)) {
    const candidate: Message[] = [{ role: 'user', content: turn.prompt }, { role: 'assistant', content: turn.answer! }, ...messages];
    if (encoder.encode(JSON.stringify(candidate)).byteLength > 48_000) break;
    messages.unshift(...candidate.slice(0, 2));
  }
  return messages;
}

/** The server-generated turn UUID namespaces commercial idempotency by owner
 * and conversation. A repeated operation never redispatches, even after error. */
export async function runSavedWorkspaceTurn(input: {
  store: Store;
  conversationId: string;
  operationKey: string;
  prompt: string;
  options?: SavedTurnOptions;
  signal: AbortSignal;
  authorize: () => Promise<void>;
  run: (input: { operationKey: string; messages: Message[] }) => Promise<Result>;
}): Promise<Result> {
  await input.authorize();
  input.signal.throwIfAborted();
  const begun = await input.store.begin(input.conversationId, { operationKey: input.operationKey, mode: 'chat', prompt: input.prompt, options: input.options });
  if (!begun) throw new Error('Conversation unavailable.');
  const { turn } = begun;
  if (!begun.created) {
    if (turn.status === 'completed' && turn.answer) {
      await input.authorize();
      return { answer: turn.answer, citations: turn.citations };
    }
    throw new Error('Conversation turn is already recorded.');
  }
  let result: Result;
  try {
    const history = await input.store.read(input.conversationId);
    if (!history) throw new Error('Conversation unavailable.');
    await input.authorize();
    input.signal.throwIfAborted();
    result = await input.run({ operationKey: 'saved-' + turn.id, messages: savedWorkspaceContext(history.turns, turn) });
  } catch (error) {
    // The runtime has returned/rejected. Its own accounting reconciliation
    // remains independent; an interrupted history row never releases a hold.
    await input.store.interrupt(input.conversationId, input.operationKey);
    throw error;
  }
  // A failed write after a settled provider result must remain pending for
  // recovery. Never mark it interrupted or dispatch it again automatically.
  const completed = await input.store.complete(input.conversationId, input.operationKey, result.answer, result.citations);
  if (!completed?.answer) throw new Error('Conversation completion unavailable.');
  await input.authorize();
  return { answer: completed.answer, citations: completed.citations };
}

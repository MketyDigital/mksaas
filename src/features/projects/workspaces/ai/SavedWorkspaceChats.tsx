'use client';

import { useRef, useState } from 'react';

import { ChatMessageRenderer } from '@/features/assistant/components/ChatMessageRenderer';

import { readMeteredChatStream } from './read-metered-chat-stream';

type Conversation = { id: string; title: string };
type Turn = { id: string; prompt: string; answer: string | null; status: 'pending' | 'completed' | 'interrupted'; citations: Array<{ url: string; title?: string }> };
type History = { conversation: Conversation; turns: Turn[]; nextBeforeOrdinal: number | null };

export function SavedWorkspaceChats({ tenantSlug, projectSlug }: { tenantSlug: string; projectSlug: string }) {
  const endpoint = `/api/tenants/${encodeURIComponent(tenantSlug)}/projects/${encodeURIComponent(projectSlug)}/ai-studio/conversations`;
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [history, setHistory] = useState<History | null>(null);
  const [draft, setDraft] = useState('');
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const lock = useRef(false);
  const stop = useRef<AbortController | null>(null);
  const retry = useRef<{ conversationId: string; prompt: string; operationKey: string } | null>(null);

  async function request<T>(url: string, options?: RequestInit): Promise<T> {
    const response = await fetch(url, { cache: 'no-store', ...options });
    if (!response.ok) throw new Error('Saved chat request could not complete.');
    return response.json() as Promise<T>;
  }
  async function list() {
    setConversations((await request<{ conversations: Conversation[] }>(endpoint)).conversations);
  }
  async function read(id: string) {
    setHistory(await request<History>(endpoint + '?id=' + encodeURIComponent(id)));
  }
  async function exclusively(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try { await work(); }
    catch { setError('Saved chat could not complete. Refresh history before retrying.'); }
    finally { lock.current = false; setBusy(false); }
  }
  async function send() {
    const prompt = draft.trim();
    if (!history || !prompt || history.turns.some((turn) => turn.status === 'pending')) return;
    const conversationId = history.conversation.id;
    await exclusively(async () => {
      const previous = retry.current;
      const operationKey = previous?.conversationId === conversationId && previous.prompt === prompt ? previous.operationKey : crypto.randomUUID();
      retry.current = { conversationId, prompt, operationKey };
      const controller = new AbortController();
      stop.current = controller;
      setStreaming(true);
      setPreview('');
      try {
        const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ action: 'send', conversationId, operationKey, prompt }) });
        await readMeteredChatStream(response, (delta) => setPreview((current) => current + delta), () => {});
        setDraft('');
        retry.current = null;
      } finally {
        setStreaming(false);
        stop.current = null;
        setPreview('');
        await read(conversationId);
        await list();
      }
    });
  }

  return (
    <section className="space-y-4 rounded-2xl border p-4" aria-label="Private saved chats">
      <h2 className="text-lg font-semibold">Private saved chats</h2>
      <p className="text-sm text-muted-foreground">Saved chats use metered AI. Files, prototypes and project tools are not yet supported in this mode.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className="rounded border px-3 py-2 text-sm" onClick={() => void exclusively(async () => {
          await list(); if (history) await read(history.conversation.id);
        })}>Refresh history</button>
        <button type="button" disabled={busy} className="rounded border px-3 py-2 text-sm" onClick={() => void exclusively(async () => {
          const { conversation } = await request<{ conversation: Conversation }>(endpoint, { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'create', title: 'New saved chat' }) });
          setDraft(''); retry.current = null; await read(conversation.id); await list();
        })}>New saved chat</button>
        <select aria-label="Open saved conversation" className="max-w-full rounded border bg-background px-3 py-2 text-sm" disabled={busy}
          value={history?.conversation.id ?? ''} onChange={(event) => {
            const id = event.target.value;
            if (id) void exclusively(async () => { setDraft(''); retry.current = null; await read(id); });
          }}>
          <option value="">Select conversation</option>
          {conversations.map((chat, index) => <option key={chat.id} value={chat.id}>{chat.title} · {index + 1}</option>)}
        </select>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {history ? <>
        {history.nextBeforeOrdinal !== null ? <button type="button" className="text-sm underline" disabled={busy} onClick={() => void exclusively(async () => {
          const older = await request<History>(endpoint + '?id=' + encodeURIComponent(history.conversation.id) + '&before=' + history.nextBeforeOrdinal);
          setHistory({ ...older, turns: [...older.turns, ...history.turns] });
        })}>Load older messages</button> : null}
        <div role="log" className="max-h-[50vh] space-y-4 overflow-auto">
          {history.turns.map((turn) => <article key={turn.id} className="space-y-2 rounded border p-3">
            <p className="text-xs font-semibold">You</p>
            <ChatMessageRenderer content={turn.prompt} tenantSlug={tenantSlug} isUserMessage />
            {turn.answer ? <>
              <p className="text-xs font-semibold">Mkety AI</p>
              <ChatMessageRenderer content={turn.answer} tenantSlug={tenantSlug} isUserMessage={false} />
              {turn.citations.map(({ url, title }) => <a key={url} className="block break-words text-sm underline" href={url} target="_blank" rel="noreferrer">{title || url}</a>)}
            </> : <p className="text-sm text-muted-foreground">{turn.status === 'pending' ? 'Pending · refresh to check recovery status' : 'Interrupted · no final answer saved'}</p>}
          </article>)}
          {preview ? <p className="whitespace-pre-wrap text-sm" aria-live="polite">{preview}</p> : null}
        </div>
        <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void send(); }}>
          <textarea aria-label="Saved chat message" maxLength={4000} value={draft} onChange={(event) => setDraft(event.target.value)}
            disabled={busy} className="w-full rounded border bg-background p-3" />
          <button type="submit" disabled={busy || !draft.trim() || history.turns.some((turn) => turn.status === 'pending')}
            className="rounded border px-3 py-2 text-sm">Send metered message</button>
          {streaming ? <button type="button" className="ml-2 rounded border px-3 py-2 text-sm" onClick={() => stop.current?.abort()}>Stop response</button> : null}
        </form>
      </> : null}
    </section>
  );
}

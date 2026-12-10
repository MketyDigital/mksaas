'use client';

import { LoaderCircle, MessageCircle, RotateCcw, Send, Sparkles } from 'lucide-react';
import { useState } from 'react';

import { ChatMessageRenderer } from '@/features/assistant/components/ChatMessageRenderer';

type StudioMode = 'chat' | 'prototype';
type StudioMessage = { role: 'user' | 'assistant'; content: string; mode: StudioMode };

interface AiStudioClientProps {
  projectName: string;
  projectSlug: string;
  tenantSlug: string;
}

const suggestions: Record<StudioMode, string[]> = {
  chat: ['Explain an AI concept simply', 'Help me plan an AI feature', 'What should I clarify before I start?'],
  prototype: [
    'Sketch a customer support assistant',
    'Prototype an onboarding flow',
    'Help me shape a small internal tool',
  ],
};

export function AiStudioClient({ projectName, projectSlug, tenantSlug }: AiStudioClientProps) {
  const [mode, setMode] = useState<StudioMode>('chat');
  const [messages, setMessages] = useState<StudioMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);

  async function sendMessage(value = draft) {
    const text = value.trim();
    if (!text || isSending) return;

    const nextMessages = [...messages, { role: 'user' as const, content: text, mode }];
    setMessages(nextMessages);
    setDraft('');
    setError(null);
    setIsSending(true);

    try {
      const response = await fetch(
        `/api/tenants/${encodeURIComponent(tenantSlug)}/projects/${encodeURIComponent(projectSlug)}/ai-studio`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode,
            messages: nextMessages.map(({ role, content }) => ({ role, content })),
          }),
        },
      );
      const result = (await response.json().catch(() => null)) as { answer?: string; error?: string } | null;
      if (!response.ok || !result?.answer) {
        throw new Error(result?.error || 'Mkety AI could not complete that response. Try again in a moment.');
      }
      setMessages([...nextMessages, { role: 'assistant', content: result.answer, mode }]);
    } catch (cause) {
      setMessages(messages);
      setDraft(text);
      setError(cause instanceof Error ? cause.message : 'Mkety AI could not complete that response.');
    } finally {
      setIsSending(false);
    }
  }

  function startNewChat() {
    setMessages([]);
    setDraft('');
    setError(null);
  }

  return (
    <section className="flex min-h-[70vh] flex-col overflow-hidden rounded-2xl border bg-card shadow-sm">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b p-5 md:p-6">
        <div className="flex gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Sparkles className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <p className="text-sm font-medium text-muted-foreground">AI Studio · {projectName}</p>
            <h1 className="mt-1 text-xl font-semibold">Think it through, then sketch it</h1>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              Ask for help or explore a prototype idea. This first version keeps the chat in this page and only replies;
              it does not edit project files or deploy anything.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={startNewChat}
          className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium hover:bg-muted"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          New chat
        </button>
      </header>

      <div className="flex flex-wrap gap-2 border-b px-5 py-3 md:px-6" role="tablist" aria-label="AI Studio mode">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'chat'}
          onClick={() => setMode('chat')}
          className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${mode === 'chat' ? 'bg-primary text-primary-foreground' : 'border hover:bg-muted'}`}
        >
          <MessageCircle className="h-4 w-4" aria-hidden="true" />
          Chat & help
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'prototype'}
          onClick={() => setMode('prototype')}
          className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${mode === 'prototype' ? 'bg-primary text-primary-foreground' : 'border hover:bg-muted'}`}
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          Prototype an idea
        </button>
      </div>

      <div
        className="flex-1 space-y-4 overflow-y-auto bg-muted/20 p-4 md:p-6"
        role="log"
        aria-live="polite"
        aria-label="AI Studio conversation"
      >
        {messages.length === 0 ? (
          <div className="mx-auto flex min-h-64 max-w-3xl flex-col justify-center">
            <p className="text-sm font-semibold">
              {mode === 'prototype' ? 'Start with the problem you want to solve' : 'What would you like help with?'}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {mode === 'prototype'
                ? 'Get a lightweight concept, screens, flow and interaction outline you can review before any implementation exists.'
                : 'Ask naturally about Mkety AI, your project, or an idea you are working through.'}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {suggestions[mode].map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => void sendMessage(suggestion)}
                  disabled={isSending}
                  className="rounded-full border bg-card px-3 py-2 text-left text-sm hover:border-primary/50 hover:bg-primary/5 disabled:opacity-50"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-4">
            {messages.map((message, index) => (
              <article
                key={`${index}-${message.role}`}
                className={`rounded-2xl border p-4 ${message.role === 'user' ? 'ml-auto max-w-[90%] border-primary/20 bg-primary/5' : 'mr-auto max-w-full bg-card'}`}
              >
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {message.role === 'user' ? 'You' : message.mode === 'prototype' ? 'Prototype guide' : 'Mkety AI'}
                </p>
                <ChatMessageRenderer
                  content={message.content}
                  tenantSlug={tenantSlug}
                  isUserMessage={message.role === 'user'}
                />
              </article>
            ))}
            {isSending ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
                <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                Thinking through it…
              </div>
            ) : null}
          </div>
        )}
      </div>

      {error ? (
        <p role="alert" className="border-t bg-destructive/5 px-5 py-3 text-sm text-destructive md:px-6">
          {error}
        </p>
      ) : null}

      <form
        className="flex items-end gap-3 border-t p-4 md:p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void sendMessage();
        }}
      >
        <label className="sr-only" htmlFor="ai-studio-prompt">
          Message Mkety AI
        </label>
        <textarea
          id="ai-studio-prompt"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              void sendMessage();
            }
          }}
          maxLength={4000}
          rows={2}
          placeholder={
            mode === 'prototype'
              ? 'Describe the user, problem, or small app idea…'
              : 'Ask a question or describe what you are thinking through…'
          }
          className="min-h-12 flex-1 resize-y rounded-xl border bg-background px-4 py-3 text-sm outline-none focus:border-primary"
          disabled={isSending}
        />
        <button
          type="submit"
          disabled={isSending || !draft.trim()}
          className="inline-flex h-12 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSending ? (
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <Send className="h-4 w-4" aria-hidden="true" />
          )}
          Send
        </button>
      </form>
    </section>
  );
}

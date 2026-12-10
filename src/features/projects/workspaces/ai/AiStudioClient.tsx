'use client';

import Link from 'next/link';
import { LoaderCircle, MessageCircle, RotateCcw, Send, Sparkles } from 'lucide-react';
import { useState } from 'react';

import { ChatMessageRenderer } from '@/features/assistant/components/ChatMessageRenderer';
import { createCustomerDeploymentRequest } from '@/features/deploy/actions';
import type { CustomerDeploymentArtifact } from '@/features/deploy/server/providers/customer-deployment-artifact';
import type { StaticAppProposal } from './static-app-artifact';

type StudioMode = 'chat' | 'prototype';
type StudioMessage = { role: 'user' | 'assistant'; content: string; mode: StudioMode };

interface AiStudioClientProps {
  canRequestPreview: boolean;
  projectName: string;
  projectSlug: string;
  previewEnvironments: Array<{ id: string; label: string }>;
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

export function AiStudioClient({
  canRequestPreview,
  projectName,
  projectSlug,
  previewEnvironments,
  tenantSlug,
}: AiStudioClientProps) {
  const [mode, setMode] = useState<StudioMode>('chat');
  const [messages, setMessages] = useState<StudioMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [appProposal, setAppProposal] = useState<(StaticAppProposal & { artifact: CustomerDeploymentArtifact }) | null>(
    null,
  );
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState(previewEnvironments[0]?.id ?? '');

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
      const result = (await response.json().catch(() => null)) as {
        answer?: string;
        error?: string;
        appProposal?: (StaticAppProposal & { artifact: CustomerDeploymentArtifact }) | null;
      } | null;
      if (!response.ok || !result?.answer) {
        throw new Error(result?.error || 'Mkety AI could not complete that response. Try again in a moment.');
      }
      if (result.appProposal) setAppProposal(result.appProposal);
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
    setAppProposal(null);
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
            <h1 className="mt-1 text-xl font-semibold">Think it through, then build a preview</h1>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              Ask for help, or generate a small static app prototype. AI drafts are shown for review; deployment is an
              explicit request and needs Platform Control approval.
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
          Build a small app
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
                ? 'Describe a small single-page app. Review its sandboxed preview, then request an approved preview deployment when a non-production environment is ready.'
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

      {appProposal ? (
        <section className="space-y-4 border-t bg-card p-4 md:p-5" aria-labelledby="ai-studio-app-preview-heading">
          <div className="mx-auto w-full max-w-4xl">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Draft app · not deployed
                </p>
                <h2 id="ai-studio-app-preview-heading" className="mt-1 text-lg font-semibold">
                  {appProposal.name}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">{appProposal.description}</p>
              </div>
              <button
                className="rounded-md border px-3 py-2 text-sm"
                onClick={() => setAppProposal(null)}
                type="button"
              >
                Discard draft
              </button>
            </div>
            <iframe
              className="mt-4 h-[480px] w-full rounded-xl border bg-white"
              title={`${appProposal.name} sandboxed app preview`}
              srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'"><meta name="referrer" content="no-referrer">${appProposal.html}`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
            />
            <p className="mt-2 text-xs text-muted-foreground">
              The preview is sandboxed. External resources, network requests, form submissions, and access to this
              workspace are blocked.
            </p>

            {canRequestPreview && previewEnvironments.length > 0 ? (
              <form action={createCustomerDeploymentRequest} className="mt-4 flex flex-wrap items-end gap-3">
                <input name="tenantSlug" type="hidden" value={tenantSlug} />
                <input name="projectSlug" type="hidden" value={projectSlug} />
                <input name="releaseRef" type="hidden" value="ai-studio-static-preview" />
                <input name="sourceRef" type="hidden" value="ai-studio-static-app" />
                <input name="artifactJson" type="hidden" value={JSON.stringify(appProposal.artifact)} />
                <label className="grid gap-1 text-sm">
                  <span>Non-production environment</span>
                  <select
                    className="min-w-64 rounded-md border bg-background px-3 py-2"
                    name="environmentId"
                    onChange={(event) => setSelectedEnvironmentId(event.target.value)}
                    required
                    value={selectedEnvironmentId}
                  >
                    {previewEnvironments.map((environment) => (
                      <option key={environment.id} value={environment.id}>
                        {environment.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
                  disabled={!selectedEnvironmentId}
                  type="submit"
                >
                  Request preview approval
                </button>
                <p className="basis-full text-xs text-muted-foreground">
                  This stores the app bundle and creates a pending request. Platform Control must approve before
                  isolated preview deployment. Preview availability also depends on customer app routing readiness.
                  Production and domains are not changed.
                </p>
              </form>
            ) : canRequestPreview ? (
              <div className="mt-4 rounded-lg border p-3 text-sm">
                <p>Create a non-production application environment in Deploy before requesting a preview.</p>
                <Link
                  className="mt-2 inline-block font-medium text-primary hover:underline"
                  href={`/app/${tenantSlug}/projects/${projectSlug}/deploy`}
                >
                  Open Deploy workspace
                </Link>
              </div>
            ) : (
              <p className="mt-4 text-sm text-muted-foreground">
                A project manager with Deploy access can request an approved non-production preview.
              </p>
            )}
          </div>
        </section>
      ) : null}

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

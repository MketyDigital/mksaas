'use client';

import { Github, LoaderCircle, MessageCircle, Paperclip, RotateCcw, Send, Sparkles, X } from 'lucide-react';
import Link from 'next/link';
import { type ChangeEvent, useRef, useState } from 'react';

import { ChatMessageRenderer } from '@/features/assistant/components/ChatMessageRenderer';
import type { StaticSiteArtifact } from '@/features/deploy/server/providers/static-site-artifact';
import { publishStaticSite } from '@/features/deploy/static-site-actions';
import { createAiStudioAgentDraft } from './actions';
import { readMeteredChatStream } from './read-metered-chat-stream';
import type { StaticAppProposal } from './static-app-artifact';

type StudioMode = 'chat' | 'prototype';
type StudioSource = { name: string; content: string };
type Citation = { url: string; title?: string };
type StudioMessage = { role: 'user' | 'assistant'; content: string; mode: StudioMode; sources?: string[]; citations?: Citation[] };

interface AiStudioClientProps {
  canCreateAgents: boolean;
  canPublishStaticSite: boolean;
  meteredChat?: { nativeSearch: boolean; streaming?: boolean; tools?: boolean } | null;
  publishedUrl?: string;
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

export function AiStudioClient({
  canCreateAgents,
  canPublishStaticSite,
  meteredChat,
  publishedUrl,
  projectName,
  projectSlug,
  tenantSlug,
}: AiStudioClientProps) {
  const [mode, setMode] = useState<StudioMode>('chat');
  const [messages, setMessages] = useState<StudioMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [streamPreview, setStreamPreview] = useState('');
  const [searching, setSearching] = useState(false);
  const [useMeteredChat, setUseMeteredChat] = useState(false);
  const [searchWeb, setSearchWeb] = useState(false);
  const [useProjectTools, setUseProjectTools] = useState(false);
  const [projectRead, setProjectRead] = useState(false);
  const sending = useRef(false);
  const meteredRetry = useRef<{ payload: string; operationKey: string } | null>(null);
  const [appProposal, setAppProposal] = useState<(StaticAppProposal & { artifact: StaticSiteArtifact }) | null>(null);
  const [agentProposal, setAgentProposal] = useState<{ name: string; instructions: string } | null>(null);
  const [sources, setSources] = useState<StudioSource[]>([]);
  const [githubRepositories, setGitHubRepositories] = useState<Array<{ fullName: string; defaultBranch: string }>>([]);
  const [selectedGitHubRepository, setSelectedGitHubRepository] = useState('');
  const [githubPath, setGitHubPath] = useState('README.md');
  const [githubStatus, setGitHubStatus] = useState<string | null>(null);
  const [isLoadingGitHub, setIsLoadingGitHub] = useState(false);

  function addSources(incoming: StudioSource[]) {
    const byName = new Map(sources.map((source) => [source.name, source]));
    for (const source of incoming) byName.set(source.name, source);
    const next = [...byName.values()];
    if (next.length > 3) throw new Error('Attach up to three files per message.');
    const totalBytes = next.reduce((total, item) => total + new TextEncoder().encode(item.content).byteLength, 0);
    if (totalBytes > 32_000) throw new Error('Attached files must total 32 KB or less.');
    setSources(next);
  }

  async function attachLocalFiles(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    setError(null);
    try {
      const added: StudioSource[] = [];
      for (const file of Array.from(input.files ?? [])) {
        if (file.size <= 0 || file.size > 16_000) throw new Error(`${file.name} must be a non-empty file under 16 KB.`);
        const content = await file.text();
        if (!content.trim() || content.includes('\0')) throw new Error(`${file.name} does not look like a text file.`);
        added.push({ name: file.name.slice(0, 200), content });
      }
      addSources(added);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The file could not be attached.');
    } finally {
      input.value = '';
    }
  }

  async function loadGitHubRepositories() {
    setIsLoadingGitHub(true);
    setGitHubStatus(null);
    try {
      const response = await fetch(
        `/api/tenants/${encodeURIComponent(tenantSlug)}/projects/${encodeURIComponent(projectSlug)}/ai-studio/github-source`,
        { cache: 'no-store' },
      );
      const result = (await response.json().catch(() => null)) as {
        repositories?: Array<{ fullName: string; defaultBranch: string }>;
        error?: string;
      } | null;
      if (!response.ok || !result?.repositories) throw new Error(result?.error ?? 'GitHub could not be loaded.');
      setGitHubRepositories(result.repositories);
      setSelectedGitHubRepository((current) => current || result.repositories?.[0]?.fullName || '');
      setGitHubStatus(
        result.repositories.length
          ? `${result.repositories.length} repositories available.`
          : 'No repositories were found.',
      );
    } catch (cause) {
      setGitHubStatus(cause instanceof Error ? cause.message : 'GitHub could not be loaded.');
    } finally {
      setIsLoadingGitHub(false);
    }
  }

  async function attachGitHubFile() {
    const [owner, repository] = selectedGitHubRepository.split('/');
    if (!owner || !repository || !githubPath.trim()) return;
    setIsLoadingGitHub(true);
    setGitHubStatus(null);
    try {
      const response = await fetch(
        `/api/tenants/${encodeURIComponent(tenantSlug)}/projects/${encodeURIComponent(projectSlug)}/ai-studio/github-source`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ owner, repository, path: githubPath.trim() }),
        },
      );
      const result = (await response.json().catch(() => null)) as { source?: StudioSource; error?: string } | null;
      if (!response.ok || !result?.source) throw new Error(result?.error ?? 'GitHub could not read that file.');
      addSources([result.source]);
      setGitHubStatus(`Attached ${result.source.name}.`);
    } catch (cause) {
      setGitHubStatus(cause instanceof Error ? cause.message : 'GitHub could not read that file.');
    } finally {
      setIsLoadingGitHub(false);
    }
  }

  async function sendMessage(value = draft) {
    const text = value.trim();
    if (!text || sending.current) return;
    sending.current = true;

    const attachedSources = sources;
    const nextMessages = [
      ...messages,
      { role: 'user' as const, content: text, mode, sources: attachedSources.map(({ name }) => name) },
    ];
    setMessages(nextMessages);
    setDraft('');
    setError(null);
    setIsSending(true);
    setStreamPreview('');
    setSearching(false);
    setProjectRead(false);

    try {
      const metered = mode === 'chat' && meteredChat && useMeteredChat;
      const tools = Boolean(metered && meteredChat.tools && meteredChat.streaming && useProjectTools);
      const nativeSearch = Boolean(meteredChat?.nativeSearch && searchWeb && !tools);
      const payload = { mode, messages: nextMessages.map(({ role, content }) => ({ role, content })), sources: attachedSources };
      if (metered) {
        const retryPayload = JSON.stringify(payload);
        if (meteredRetry.current?.payload !== retryPayload) {
          meteredRetry.current = { payload: retryPayload, operationKey: crypto.randomUUID() };
        }
      }
      const response = await fetch(
        `/api/tenants/${encodeURIComponent(tenantSlug)}/projects/${encodeURIComponent(projectSlug)}/ai-studio`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...payload,
            ...(metered && meteredRetry.current ? { meteredChat: { operationKey: meteredRetry.current.operationKey, nativeSearch, ...(meteredChat.streaming ? { stream: true } : {}), ...(tools ? { tools: true } : {}) } } : {}),
          }),
        },
      );
      const result = (response.ok && metered && meteredChat.streaming && response.headers?.get('content-type')?.includes('application/x-ndjson')
        ? await readMeteredChatStream(response, (delta) => setStreamPreview((current) => current + delta), setSearching,
          () => { setStreamPreview(''); setProjectRead(true); })
        : await response.json().catch(() => null)) as {
        answer?: string;
        citations?: Citation[];
        error?: string;
        appProposal?: (StaticAppProposal & { artifact: StaticSiteArtifact }) | null;
        agentProposal?: { name: string; instructions: string } | null;
      } | null;
      if (!response.ok || !result?.answer) {
        throw new Error(result?.error || 'Mkety AI could not complete that response. Try again in a moment.');
      }
      if (result.appProposal) setAppProposal(result.appProposal);
      if (result.agentProposal) setAgentProposal(result.agentProposal);
      setMessages([...nextMessages, { role: 'assistant', content: result.answer, mode, citations: result.citations }]);
      meteredRetry.current = null;
      setSources([]);
    } catch (cause) {
      setMessages(messages);
      setDraft(text);
      setError(cause instanceof Error ? cause.message : 'Mkety AI could not complete that response.');
    } finally {
      sending.current = false;
      setStreamPreview('');
      setSearching(false);
      setProjectRead(false);
      setIsSending(false);
    }
  }

  function startNewChat() {
    setMessages([]);
    setDraft('');
    setAppProposal(null);
    setAgentProposal(null);
    setSources([]);
    setError(null);
    meteredRetry.current = null;
  }

  return (
    <section className="flex min-h-[70vh] flex-col overflow-hidden rounded-3xl border border-primary/15 bg-card shadow-sm">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b bg-primary/5 p-5 sm:p-8">
        <div className="flex gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Sparkles className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <p className="text-sm font-medium text-muted-foreground">AI Workspace · {projectName}</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Chat and build</h1>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              Ask a question, work with project files, or build a static app and review it before publishing.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={startNewChat}
          disabled={isSending}
          className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium hover:bg-muted"
        >
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          New chat
        </button>
      </header>

      <div className="flex flex-wrap gap-2 border-b px-5 py-3 md:px-6" role="tablist" aria-label="AI Workspace mode">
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

      {agentProposal ? (
        <section className="space-y-3 border-t bg-card p-4 md:p-5" aria-labelledby="ai-studio-agent-draft-heading">
          <div className="mx-auto w-full max-w-3xl">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Agent draft · not created
            </p>
            <h2 id="ai-studio-agent-draft-heading" className="mt-1 text-lg font-semibold">
              {agentProposal.name}
            </h2>
            <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 text-sm">
              {agentProposal.instructions}
            </pre>
            {canCreateAgents ? (
              <form action={createAiStudioAgentDraft} className="mt-3 flex flex-wrap items-center gap-3">
                <input name="tenantSlug" type="hidden" value={tenantSlug} />
                <input name="projectSlug" type="hidden" value={projectSlug} />
                <input name="name" type="hidden" value={agentProposal.name} />
                <input name="instructions" type="hidden" value={agentProposal.instructions} />
                <button
                  className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
                  type="submit"
                >
                  Create agent draft
                </button>
                <button
                  className="rounded-md border px-3 py-2 text-sm"
                  onClick={() => setAgentProposal(null)}
                  type="button"
                >
                  Discard
                </button>
                <span className="text-xs text-muted-foreground">
                  Creates a draft only. Publishing remains a separate action.
                </span>
              </form>
            ) : (
              <p className="mt-3 text-sm text-muted-foreground">
                A project manager with AI Workspace access can create this draft.
              </p>
            )}
          </div>
        </section>
      ) : null}

      <div
        className="flex-1 space-y-4 overflow-y-auto bg-background p-4 md:p-6"
        role="log"
        aria-live="polite"
        aria-label="AI Workspace conversation"
      >
        {messages.length === 0 ? (
          <div className="mx-auto flex min-h-64 max-w-3xl flex-col justify-center">
            <p className="text-sm font-semibold">
              {mode === 'prototype' ? 'Start with the problem you want to solve' : 'What would you like help with?'}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {mode === 'prototype'
                ? 'Describe a small single-page app. Review its preview, then publish through Deploy if your project has access.'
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
                {message.sources?.length ? (
                  <p className="mt-2 text-xs text-muted-foreground">Attached: {message.sources.join(', ')}</p>
                ) : null}
                {message.citations?.length ? (
                  <ul className="mt-3 space-y-1 text-sm" aria-label="Web sources">
                    {message.citations.map(({ url, title }) => (
                      /^https?:\/\//i.test(url) ? (
                        <li key={url}><a className="break-words text-primary underline" href={url} target="_blank" rel="noreferrer">{title || url}</a></li>
                      ) : null
                    ))}
                  </ul>
                ) : null}
              </article>
            ))}
            {isSending && streamPreview ? (
              <article className="mr-auto max-w-full rounded-2xl border bg-card p-4">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Mkety AI · provisional</p>
                <p className="whitespace-pre-wrap break-words text-sm">{streamPreview}</p>
              </article>
            ) : null}
            {isSending ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
                <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />
                {searching ? 'Searching the web…' : projectRead && !streamPreview ? 'Project information checked. Preparing answer…' : streamPreview ? 'Finishing response…' : 'Thinking through it…'}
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

            {canPublishStaticSite ? (
              <form action={publishStaticSite} className="mt-4 flex flex-wrap items-end gap-3">
                <input name="tenantSlug" type="hidden" value={tenantSlug} />
                <input name="projectSlug" type="hidden" value={projectSlug} />
                <input name="artifactJson" type="hidden" value={JSON.stringify(appProposal.artifact)} />
                <button
                  className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
                  type="submit"
                >
                  Publish with Deploy
                </button>
                <p className="basis-full text-xs text-muted-foreground">
                  This publishes a static site to the workspace’s Cloudflare Pages production site. A workspace manager
                  with Deploy access can publish directly; no extra Platform Control approval is required.
                </p>
              </form>
            ) : (
              <div className="mt-4 rounded-lg border p-3 text-sm">
                <p>A workspace manager with Deploy access can publish this static site.</p>
                <Link
                  className="mt-2 inline-block font-medium text-primary hover:underline"
                  href={`/app/${tenantSlug}/projects/${projectSlug}/deploy`}
                >
                  Open Deploy workspace
                </Link>
              </div>
            )}
          </div>
        </section>
      ) : null}

      {publishedUrl ? (
        <aside className="border-t bg-emerald-50 p-4 text-sm text-emerald-950" role="status">
          Static site published:{' '}
          <a className="font-medium underline" href={publishedUrl} rel="noreferrer" target="_blank">
            {publishedUrl}
          </a>
        </aside>
      ) : null}

      <section className="space-y-3 border-t bg-card px-4 py-3 md:px-5" aria-label="AI Workspace sources">
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm hover:bg-muted">
            <Paperclip className="h-4 w-4" aria-hidden="true" />
            Add text files
            <input
              className="sr-only"
              type="file"
              multiple
              accept=".txt,.md,.json,.csv,.html,.css,.js,.jsx,.ts,.tsx,.yaml,.yml,.xml"
              onChange={(event) => void attachLocalFiles(event)}
              disabled={isSending}
            />
          </label>
          <button
            className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
            type="button"
            disabled={isLoadingGitHub || isSending}
            onClick={() => void loadGitHubRepositories()}
          >
            <Github className="h-4 w-4" aria-hidden="true" />
            {isLoadingGitHub ? 'Loading GitHub…' : 'Load GitHub repositories'}
          </button>
          {!githubRepositories.length ? (
            <Link
              className="text-sm font-medium text-primary hover:underline"
              href={`/api/integrations/github/user-connect?returnUrl=${encodeURIComponent(`/app/${tenantSlug}/projects/${projectSlug}/ai/studio`)}`}
            >
              Connect GitHub
            </Link>
          ) : null}
        </div>
        {githubRepositories.length ? (
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1 text-xs text-muted-foreground">
              Repository
              <select
                className="min-w-56 rounded-md border bg-background px-3 py-2 text-sm text-foreground"
                value={selectedGitHubRepository}
                onChange={(event) => setSelectedGitHubRepository(event.target.value)}
                disabled={isSending || isLoadingGitHub}
              >
                {githubRepositories.map((repository) => (
                  <option key={repository.fullName} value={repository.fullName}>
                    {repository.fullName}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs text-muted-foreground">
              File path
              <input
                className="min-w-52 rounded-md border bg-background px-3 py-2 text-sm text-foreground"
                value={githubPath}
                onChange={(event) => setGitHubPath(event.target.value)}
                placeholder="src/app.tsx"
                maxLength={240}
                disabled={isSending || isLoadingGitHub}
              />
            </label>
            <button
              className="rounded-md border px-3 py-2 text-sm"
              type="button"
              onClick={() => void attachGitHubFile()}
              disabled={isSending || isLoadingGitHub || !selectedGitHubRepository || !githubPath.trim()}
            >
              Attach file
            </button>
          </div>
        ) : null}
        {sources.length ? (
          <ul className="flex flex-wrap gap-2" aria-label="Attached source files">
            {sources.map((source) => (
              <li
                key={source.name}
                className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs"
              >
                {source.name}
                <button
                  type="button"
                  aria-label={`Remove ${source.name}`}
                  onClick={() => setSources((current) => current.filter((item) => item.name !== source.name))}
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Up to three text files (16 KB each) are sent with your next message only. GitHub access is read-only in AI
          Studio.
        </p>
        {githubStatus ? (
          <p className="text-xs text-muted-foreground" role="status">
            {githubStatus}
          </p>
        ) : null}
      </section>

      {error ? (
        <p role="alert" className="border-t bg-destructive/5 px-5 py-3 text-sm text-destructive md:px-6">
          {error}
        </p>
      ) : null}

      {meteredChat && mode === 'chat' ? (
        <fieldset className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t px-4 py-3 text-sm md:px-5" disabled={isSending}>
          <legend className="sr-only">Chat billing and search</legend>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={useMeteredChat} onChange={(event) => setUseMeteredChat(event.target.checked)} />
            Use MKredit for this chat
          </label>
          {useMeteredChat && meteredChat.nativeSearch ? (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={searchWeb} onChange={(event) => { setSearchWeb(event.target.checked); if (event.target.checked) setUseProjectTools(false); }} />
              Search the web
            </label>
          ) : null}
          {useMeteredChat && meteredChat.streaming && meteredChat.tools ? (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={useProjectTools} onChange={(event) => { setUseProjectTools(event.target.checked); if (event.target.checked) setSearchWeb(false); }} />
              Read project information (may use a second metered step)
            </label>
          ) : null}
        </fieldset>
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

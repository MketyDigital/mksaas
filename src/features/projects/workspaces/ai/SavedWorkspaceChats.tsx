'use client';

import { type ChangeEvent, useRef, useState } from 'react';

import { ChatMessageRenderer } from '@/features/assistant/components/ChatMessageRenderer';

import { readMeteredChatStream } from './read-metered-chat-stream';
import { WorkspaceGithubPanel } from './WorkspaceGithubPanel';
import { WorkspaceOriginalFilesPanel } from './WorkspaceOriginalFilesPanel';
import { WorkspaceVoiceControls } from './WorkspaceVoiceControls';

type Conversation = { id: string; title: string };
type Source = { name: string; content: string };
type Turn = { sourceNames: string[]; nativeSearch: boolean; projectTools?: boolean; id: string; prompt: string; answer: string | null; status: 'pending' | 'completed' | 'interrupted'; citations: Array<{ url: string; title?: string }> };
type History = { conversation: Conversation; turns: Turn[]; nextBeforeOrdinal: number | null };

export function SavedWorkspaceChats({ tenantSlug, projectSlug, nativeSearchAvailable, projectToolsAvailable, voiceAvailable, researchAvailable, githubAvailable, pdfAvailable, libraryAvailable, originalsAvailable }: { tenantSlug: string; projectSlug: string; nativeSearchAvailable: boolean; projectToolsAvailable: boolean; voiceAvailable: boolean; researchAvailable: boolean; githubAvailable: boolean; pdfAvailable: boolean; libraryAvailable: boolean; originalsAvailable: boolean }) {
  const endpoint = `/api/tenants/${encodeURIComponent(tenantSlug)}/projects/${encodeURIComponent(projectSlug)}/ai-studio/conversations`;
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [history, setHistory] = useState<History | null>(null);
  const [draft, setDraft] = useState('');
  const [sources, setSources] = useState<Source[]>([]);
  const [referenceUrl, setReferenceUrl] = useState('');
  const [saveReference,setSaveReference]=useState(false);
  const [stored,setStored]=useState<Array<{id:string;name:string;byteLength:number}>>([]);
  const [nextOffset,setNextOffset]=useState<number|null>(null);
  const [storedOffset,setStoredOffset]=useState(0);
  const [nativeSearch, setNativeSearch] = useState(false);
  const [projectTools, setProjectTools] = useState(false);
  const [projectRead, setProjectRead] = useState(false);
  const [searching, setSearching] = useState(false);
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const lock = useRef(false);
  const stop = useRef<AbortController | null>(null);
  const retry = useRef<{ conversationId: string; prompt: string; optionsKey: string; operationKey: string } | null>(null);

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
  async function attach(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    input.value = '';
    await exclusively(async () => {
      if (files.length > 3 || files.some((file) => file.size < 1 || file.size > 16000)) throw new Error('File size');
      const next = await Promise.all(files.map(async (file) => ({ name: file.name.slice(0, 200), content: await file.text() })));
      if (next.some(({ content }) => !content.trim() || content.includes('\0')) || new TextEncoder().encode(JSON.stringify(next)).byteLength > 24000) throw new Error('File size');
      setSources(next);
    });
  }
  async function reference(kind: 'document' | 'url', body: File | string) {
    await exclusively(async () => {
      if (sources.length >= 3) throw new Error('Source limit');
      const response = await request<{ source: Source; savedId?:string|null }>(endpoint.replace(/conversations$/, 'research'), { method: 'POST',
        headers: { 'x-workspace-reference-kind': kind, ...(libraryAvailable&&saveReference?{'x-workspace-save-reference':'true'}:{}), ...(typeof body === 'string' ? {} : { 'x-workspace-filename': encodeURIComponent(body.name) }) }, body });
      const next = [...sources, { name: response.source.name, content: response.source.content }];
      if (new TextEncoder().encode(JSON.stringify(next)).byteLength > 24000) throw new Error('Source limit');
      setSources(next);
      if (kind === 'url') setReferenceUrl('');
      if(libraryAvailable&&saveReference){if(response.savedId===null)setError('Extracted successfully, but the saved reference allowance is full.');else await loadLibrary(0);}
    });
  }
  async function loadLibrary(offset:number){
    const result=await request<{sources:Array<{id:string;name:string;byteLength:number}>;nextOffset:number|null}>(endpoint.replace(/conversations$/,'research')+'?offset='+offset);
    setStored(result.sources);setNextOffset(result.nextOffset);setStoredOffset(offset);
  }
  async function attachStored(id:string){
    await exclusively(async()=>{
      if(sources.length>=3)throw new Error('Source limit');
      const result=await request<{source:Source}>(endpoint.replace(/conversations$/,'research')+'?id='+encodeURIComponent(id));
      const next=[...sources,{name:result.source.name,content:result.source.content}];
      if(new TextEncoder().encode(JSON.stringify(next)).byteLength>24000)throw new Error('Source limit');
      setSources(next);
    });
  }
  async function send() {
    const prompt = draft.trim();
    if (!history || !prompt || history.turns.some((turn) => turn.status === 'pending')) return;
    const conversationId = history.conversation.id;
    await exclusively(async () => {
      const options = { nativeSearch: nativeSearchAvailable && nativeSearch, projectTools: projectToolsAvailable && projectTools, sources };
      const optionsKey = JSON.stringify(options);
      const previous = retry.current;
      const operationKey = previous?.conversationId === conversationId && previous.prompt === prompt && previous.optionsKey === optionsKey ? previous.operationKey : crypto.randomUUID();
      retry.current = { conversationId, prompt, optionsKey, operationKey };
      const controller = new AbortController();
      stop.current = controller;
      setStreaming(true);
      setPreview('');
      try {
        const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
          body: JSON.stringify({ action: 'send', conversationId, operationKey, prompt, options }) });
        await readMeteredChatStream(response, (delta) => setPreview((current) => current + delta), setSearching, () => { setPreview(''); setProjectRead(true); });
        setDraft('');
        setSources([]);
        retry.current = null;
      } finally {
        setStreaming(false);
        setSearching(false);
        setProjectRead(false);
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
      <p className="text-sm text-muted-foreground">Saved chats use metered AI. Text attachments are stored privately with the current turn. Earlier attachment contents are not resent automatically. Prototypes use the separate builder. Project tools, if enabled, are read-only.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className="rounded border px-3 py-2 text-sm" onClick={() => void exclusively(async () => {
          await list(); if (history) await read(history.conversation.id);
        })}>Refresh history</button>
        <button type="button" disabled={busy} className="rounded border px-3 py-2 text-sm" onClick={() => void exclusively(async () => {
          const { conversation } = await request<{ conversation: Conversation }>(endpoint, { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'create', title: 'New saved chat' }) });
          setDraft(''); setSources([]); retry.current = null; await read(conversation.id); await list();
        })}>New saved chat</button>
        <select aria-label="Open saved conversation" className="max-w-full rounded border bg-background px-3 py-2 text-sm" disabled={busy}
          value={history?.conversation.id ?? ''} onChange={(event) => {
            const id = event.target.value;
            if (id) void exclusively(async () => { setDraft(''); setSources([]); retry.current = null; await read(id); });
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
            <p className="text-xs font-semibold">You{turn.nativeSearch ? ' · web search' : turn.projectTools ? ' · project tools' : ''}</p>
            {turn.sourceNames?.length ? <p className="text-xs text-muted-foreground">Attached: {turn.sourceNames.join(', ')}</p> : null}
            <ChatMessageRenderer content={turn.prompt} tenantSlug={tenantSlug} isUserMessage />
            {turn.answer ? <>
              <p className="text-xs font-semibold">Mkety AI</p>
              <ChatMessageRenderer content={turn.answer} tenantSlug={tenantSlug} isUserMessage={false} />
              {turn.citations.map(({ url, title }) => <a key={url} className="block break-words text-sm underline" href={url} target="_blank" rel="noreferrer">{title || url}</a>)}
            </> : <p className="text-sm text-muted-foreground">{turn.status === 'pending' ? 'Pending · refresh to check recovery status' : 'Interrupted · no final answer saved'}</p>}
          </article>)}
          {projectRead ? <p className="text-sm" role="status">Project information checked.</p> : null}
          {searching ? <p className="text-sm" role="status">Searching the web…</p> : null}
          {preview ? <p className="whitespace-pre-wrap text-sm" aria-live="polite">{preview}</p> : null}
        </div>
        <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void send(); }}>
          {history.turns.some((turn) => turn.status === 'pending') ? <button type="button" disabled={busy} className="rounded border px-3 py-2 text-sm" onClick={() => void exclusively(async () => {
            await request(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'recover', conversationId: history.conversation.id }) });
            await read(history.conversation.id);
          })}>Check abandoned turn (after 10 minutes)</button> : null}
          <label className="block text-sm">Attach text files (up to 3)
            <input type="file" multiple accept=".txt,.md,.csv,.json,.xml,.yaml,.html,.css,.js,.ts" disabled={busy} onChange={(event) => void attach(event)} />
          </label>
          {researchAvailable ? <div className="space-y-2 rounded border p-2 text-sm">
            <label className="block">Extract a document (2 MB maximum, up to 16 KB extracted text)<input type="file" accept={".docx,.xlsx,.zip,.csv,.txt,.md" + (pdfAvailable ? ",.pdf" : "")} disabled={busy || sources.length >= 3} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void reference('document', file); }} /></label>
            <label className="block">Direct documentation URL<input className="w-full rounded border bg-background p-2" type="url" maxLength={1800} value={referenceUrl} disabled={busy} onChange={(event) => setReferenceUrl(event.target.value)} /></label>
            <button type="button" disabled={busy || !referenceUrl.trim() || sources.length >= 3} onClick={() => void reference('url', referenceUrl.trim())}>Retrieve reference</button>
            {libraryAvailable?<div className="space-y-2 rounded border p-2">
              <label className="block"><input type="checkbox" checked={saveReference} disabled={busy} onChange={event=>setSaveReference(event.target.checked)}/> Save extracted text privately for reuse</label>
              <p className="text-xs">Original files are not retained. Deleting a saved copy does not delete text already sent in a chat.</p>
              <button type="button" disabled={busy} onClick={()=>void exclusively(()=>loadLibrary(0))}>Load saved references</button>
              {stored.map(item=><div key={item.id} className="flex flex-wrap items-center gap-2 border-t py-1"><span className="break-all">{item.name} · {item.byteLength} bytes</span>
                <button type="button" disabled={busy||sources.length>=3} onClick={()=>void attachStored(item.id)}>Attach</button>
                <button type="button" disabled={busy} onClick={()=>void exclusively(async()=>{await request(endpoint.replace(/conversations$/,'research')+'?id='+encodeURIComponent(item.id),{method:'DELETE'});await loadLibrary(storedOffset);})}>Remove saved copy</button>
              </div>)}
              {storedOffset>0?<button type="button" disabled={busy} onClick={()=>void exclusively(()=>loadLibrary(Math.max(0,storedOffset-50)))}>Previous</button>:null}
              {nextOffset!==null?<button type="button" disabled={busy} onClick={()=>void exclusively(()=>loadLibrary(nextOffset))}>Next</button>:null}
            </div>:null}
            <p className="text-xs">Approved public documentation origins only. No remote execution. Extracted references are reviewed before sending to the metered chat.</p>
          </div> : null}
          {originalsAvailable?<WorkspaceOriginalFilesPanel endpoint={endpoint.replace(/conversations$/,'original-files')} disabled={busy} onSource={source=>{
            const next=[...sources,source];
            if(next.length>3||new TextEncoder().encode(JSON.stringify(next)).byteLength>24000){setError('Source limit exceeded. Remove an attachment first.');return;}
            setSources(next);
          }}/>:null}
          {githubAvailable ? <WorkspaceGithubPanel endpoint={endpoint.replace(/conversations$/, 'github-app')} onSource={(source) => {
            const next = [...sources, source];
            if (next.length > 3 || new TextEncoder().encode(JSON.stringify(next)).byteLength > 24000) { setError('Source limit exceeded. Remove an attachment first.'); return; }
            setSources(next);
          }} /> : null}
          {sources.length ? <p className="text-sm">{sources.map(({ name }) => name).join(', ')} <button type="button" disabled={busy} onClick={() => setSources([])}>Remove</button></p> : null}
          {nativeSearchAvailable ? <label className="block text-sm"><input type="checkbox" checked={nativeSearch} disabled={busy} onChange={(event) => { setNativeSearch(event.target.checked); if (event.target.checked) setProjectTools(false); }} /> Metered web search</label> : null}
          {projectToolsAvailable ? <label className="block text-sm"><input type="checkbox" checked={projectTools} disabled={busy}
            onChange={(event) => { setProjectTools(event.target.checked); if (event.target.checked) setNativeSearch(false); }} /> Metered read-only project tools</label> : null}
          <textarea aria-label="Saved chat message" maxLength={4000} value={draft} onChange={(event) => setDraft(event.target.value)}
            disabled={busy} className="w-full rounded border bg-background p-3" />
          <button type="submit" disabled={busy || !draft.trim() || history.turns.some((turn) => turn.status === 'pending')}
            className="rounded border px-3 py-2 text-sm">Send metered message</button>
          {streaming ? <button type="button" className="ml-2 rounded border px-3 py-2 text-sm" onClick={() => stop.current?.abort()}>Stop response</button> : null}
        </form>
        {voiceAvailable ? <WorkspaceVoiceControls key={history.conversation.id} endpoint={endpoint.replace(/conversations$/, 'voice')} latestAnswer={history.turns.filter((turn) => turn.status === 'completed').at(-1)?.answer ?? ''}
          disabled={busy} onTranscript={(text) => setDraft((current) => (current + (current ? ' ' : '') + text).slice(0, 4000))} /> : null}
      </> : null}
    </section>
  );
}

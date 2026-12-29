'use client';

import { useRef, useState } from 'react';
import { publishStaticSite } from '@/features/deploy/static-site-actions';
import { BuilderMonacoEditor } from './BuilderMonacoEditor';
import { WorkspaceSandboxTaskPanel } from './WorkspaceSandboxTaskPanel';
import { buildSafeBuilderPreview } from './builder-preview';
import type { BuilderFile, BuilderRevision } from './builder-revision';

type Revision = { id: string; ordinal: number; sha256: string; manifest: BuilderRevision };
type History = { id: string; ordinal: number; sha256: string };
const initialFiles: BuilderFile[] = [{ path: 'index.html', content: '<!doctype html>\n<html><body><h1>My application</h1></body></html>' }];

export function WorkspaceBuilderPanel({ tenantSlug, projectSlug, canPublish = false, canExecute = false, previewDomain }: { tenantSlug: string; projectSlug: string; canPublish?: boolean; canExecute?: boolean; previewDomain?: string }) {
  const url = `/api/tenants/${encodeURIComponent(tenantSlug)}/projects/${encodeURIComponent(projectSlug)}/ai-studio/builder`;
  const [head, setHead] = useState<Revision | null>(null);
  const [history, setHistory] = useState<History[]>([]);
  const [files, setFiles] = useState<readonly BuilderFile[]>(initialFiles);
  const [selected, setSelected] = useState('index.html');
  const [path, setPath] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ page: string; html: string } | null>(null);
  const lock = useRef(false);
  const dirty = JSON.stringify(files) !== JSON.stringify(head?.manifest.files ?? initialFiles);
  async function request(query = '', body?: unknown) {
    const response = await fetch(url + query, body === undefined ? { cache: 'no-store' } : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error('Builder request failed. Check access, file limits or stale revisions.');
    return await response.json() as { revision: Revision | null; history: History[] };
  }
  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Builder unavailable.'); }
    finally { lock.current = false; setBusy(false); }
  }
  function replace(next: readonly BuilderFile[]) {
    setPreview(null); setFiles(next); setSelected(next.find((file) => file.path === selected)?.path ?? next[0]?.path ?? '');
  }
  async function load() {
    if (dirty && !window.confirm('Discard unsaved changes?')) return;
    await run(async () => {
      const result = await request();
      setHead(result.revision); setHistory(result.history); replace(result.revision?.manifest.files ?? initialFiles); setLoaded(true);
    });
  }
  async function save() {
    await run(async () => {
      const before = new Map(head?.manifest.files.map((file) => [file.path, file.content]) ?? []);
      const after = new Map(files.map((file) => [file.path, file.content]));
      const changes = [...new Set([...before.keys(), ...after.keys()])].map((path) => ({
        path, before: before.get(path) ?? null, after: after.get(path) ?? null,
      })).filter((change) => change.before !== change.after);
      const result = await request('', head ? { action: 'patch', expectedId: head.id, expectedDigest: head.sha256, changes } : { action: 'create', files });
      setHead(result.revision); setHistory(result.history); replace(result.revision?.manifest.files ?? files);
    });
  }
  const active = files.find((file) => file.path === selected);
  return <section className="space-y-3 rounded-xl border p-4" aria-label="Multi-file builder">
    <h2 className="text-lg font-semibold">Multi-file builder</h2>
    <p className="text-sm text-muted-foreground">Private revision history and source export. Editing does not publish an application.</p>
    <button type="button" className="rounded border px-3 py-2" disabled={busy} onClick={() => void load()}>{loaded ? 'Reload latest' : 'Open builder'}</button>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    {loaded ? <>
      <div className="flex flex-wrap gap-2">
        {files.map((file) => <button type="button" className="rounded border px-2 py-1" aria-pressed={selected === file.path} disabled={busy} key={file.path} onClick={() => setSelected(file.path)}>{file.path}</button>)}
      </div>
      <label className="block text-sm">New file path <input className="rounded border p-2" value={path} disabled={busy} onChange={(event) => setPath(event.target.value)} /></label>
      <button type="button" className="rounded border px-3 py-2" disabled={busy || !path || files.length >= 40 || files.some((file) => file.path.toLowerCase() === path.toLowerCase())} onClick={() => { setFiles([...files, { path, content: '' }]); setSelected(path); setPath(''); }}>Add file</button>
      {active ? <div className="space-y-2">
        <p className="text-sm">Edit {active.path}</p>
        <BuilderMonacoEditor path={active.path} value={active.content} disabled={busy} onChange={(content) => setFiles((current) => current.map((file) => file.path === active.path ? { ...file, content } : file))} />
        <button type="button" className="rounded border px-3 py-2" disabled={busy || active.path === 'index.html'} onClick={() => replace(files.filter((file) => file.path !== active.path))}>Delete selected file</button>
      </div> : null}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="rounded bg-primary px-3 py-2 text-primary-foreground" disabled={busy || Boolean(head && !dirty)} onClick={() => void save()}>Save revision</button>
        <span className="text-sm">{dirty ? 'Unsaved changes' : head ? `Saved revision ${head.ordinal}` : 'Not saved'}</span>
        {head ? <a className="text-sm underline" href={url + '?id=' + encodeURIComponent(head.id) + '&download=zip'}>Download saved ZIP</a> : null}
      </div>
      {head && !dirty ? <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span>Preview saved page</span>
          {head.manifest.files.filter((file) => /\.html$/i.test(file.path)).map(({ path }) => (
            <button type="button" className="rounded border px-3 py-2" key={path} disabled={busy}
              aria-pressed={preview?.page === path}
              onClick={() => void run(async () => {
                setPreview(null);
                setPreview({ page: path, html: await buildSafeBuilderPreview(head.manifest, head.sha256, path) });
              })}>{path}</button>
          ))}
        </div>
        {preview ? <>
          <p className="text-sm text-muted-foreground">Previewing {preview.page}. Try expandable sections, checkboxes and radio buttons. Scripts, links and network access are disabled.</p>
          <iframe key={preview.page} title="Builder layout preview" sandbox="" referrerPolicy="no-referrer" srcDoc={preview.html} className="h-96 w-full rounded border bg-white" />
          <button type="button" className="rounded border px-3 py-2" onClick={() => setPreview(null)}>Close preview</button>
        </> : null}
      </div> : null}
      {canExecute ? <WorkspaceSandboxTaskPanel endpoint={url.replace(/builder$/, 'sandbox')} revisionId={head && !dirty ? head.id : null} previewDomain={previewDomain} /> : null}
      {head && !dirty && canPublish ? <form action={publishStaticSite} onSubmit={(event) => { if (!window.confirm('Publish this saved revision to the project production site?')) event.preventDefault(); }}>
        <input type="hidden" name="tenantSlug" value={tenantSlug} />
        <input type="hidden" name="projectSlug" value={projectSlug} />
        <input type="hidden" name="builderRevisionId" value={head.id} />
        <input type="hidden" name="builderRevisionDigest" value={head.sha256} />
        <button type="submit" className="rounded border px-3 py-2" disabled={busy}>Publish saved revision</button>
      </form> : null}
      {history.length ? <div className="space-y-2"><h3 className="font-medium">Revision history</h3>
        {history.map((revision) => <div key={revision.id} className="flex items-center gap-3 text-sm">
          <span>Revision {revision.ordinal}</span>
          <a className="underline" href={url + '?id=' + encodeURIComponent(revision.id) + '&download=zip'}>ZIP</a>
          <button type="button" className="underline" disabled={busy || head?.id === revision.id} onClick={() => {
            if (dirty && !window.confirm('Replace unsaved edits with this revision?')) return;
            void run(async () => { const result = await request('?id=' + encodeURIComponent(revision.id)); if (result.revision) replace(result.revision.manifest.files); });
          }}>Restore to draft</button>
        </div>)}
      </div> : null}
    </> : null}
  </section>;
}

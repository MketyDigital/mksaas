'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { WORKSPACE_PREVIEW_EXCHANGE_PATH } from '@/shared/sandbox/workspace-preview-origin';

type Task = 'run' | 'build' | 'test' | 'preview';
type Submission = { operationKey: string; revisionId: string; task: Task };
type TaskResult = { status: 'succeeded' | 'failed' | 'timed-out' | 'cancelled'; output: string; outputTruncated: boolean; runtimeMs: number };
type PreviewTicket = { action: string; code: string; expiresAt: number };
type Status = { state: 'preview-ready'; expiresAt: number } | { state: 'pending' | 'reconcile' | 'cancelling' | 'cancelled' } | { state: 'completed' | 'failed'; result: TaskResult | null };
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function parseStatus(raw: unknown): Status {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid task status.');
  const value = raw as Record<string, unknown>;
  if (value.state === 'preview-ready' && typeof value.expiresAt === 'number' && Number.isSafeInteger(value.expiresAt)) {
    return { state: 'preview-ready', expiresAt: value.expiresAt };
  }
  if (value.state === 'pending' || value.state === 'reconcile' || value.state === 'cancelling' || value.state === 'cancelled') return { state: value.state };
  if (value.state !== 'completed' && value.state !== 'failed') throw new Error('Invalid task status.');
  if (value.state === 'failed' && value.result === null) return { state: 'failed', result: null };
  if (!value.result || typeof value.result !== 'object') throw new Error('Task result is unavailable.');
  const result = value.result as TaskResult;
  if (!['succeeded', 'failed', 'timed-out', 'cancelled'].includes(result.status) ||
      (value.state === 'completed') !== (result.status === 'succeeded') ||
      typeof result.output !== 'string' || new TextEncoder().encode(result.output).byteLength > 65_536 ||
      typeof result.outputTruncated !== 'boolean' || !Number.isSafeInteger(result.runtimeMs) ||
      result.runtimeMs < 0 || result.runtimeMs > 1_800_000) throw new Error('Invalid task result.');
  return { state: value.state, result };
}

/** Never create a second operation on ambiguous POST.
 * Lookup remains available when the draft is edited, and a user can resume a
 * known task after navigation. All authorization lives on the API.
 */
export function WorkspaceSandboxTaskPanel({ endpoint, revisionId, previewDomain }: {
  endpoint: string; revisionId: string | null; previewDomain?: string;
}) {
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [jobId, setJobId] = useState('');
  const [lookup, setLookup] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const [ticket, setTicket] = useState<PreviewTicket | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const terminal = status?.state === 'completed' || status?.state === 'failed' || status?.state === 'cancelled';

  const action = useCallback(async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await work(); }
    catch {
      setError('Task request could not be confirmed. Retry the same submission or check its status; do not start another task.');
    } finally { lock.current = false; setBusy(false); }
  }, []);

  async function submit(candidate: Submission) {
    await action(async () => {
      setSubmission(candidate); setStatus(null); setTicket(null);
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify(candidate), signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error('Task submission unavailable.');
      const raw = await response.json() as { jobId?: unknown };
      if (typeof raw.jobId !== 'string' || !uuid.test(raw.jobId)) throw new Error('Invalid task identity.');
      setJobId(raw.jobId); setLookup(raw.jobId); setStatus({ state: 'pending' }); setSubmission(null);
    });
  }

  const refresh = useCallback(async (id: string) => {
    if (!uuid.test(id)) return;
    await action(async () => {
      const response = await fetch(endpoint + '?jobId=' + encodeURIComponent(id), {
        cache: 'no-store', signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error('Task lookup unavailable.');
      const next = parseStatus(await response.json());
      setJobId(id); setLookup(id); setStatus(next);
      if (next.state !== 'preview-ready') setTicket(null);
    });
  }, [action, endpoint]);

  useEffect(() => {
    if (!previewDomain || !jobId || terminal || submission) return;
    const timer = setInterval(() => { void refresh(jobId); }, 2500);
    return () => clearInterval(timer);
  }, [previewDomain, jobId, terminal, submission, refresh]);

  async function cancel() {
    if (!uuid.test(jobId)) return;
    await action(async () => {
      setTicket(null);
      const response = await fetch(endpoint, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ jobId }), signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error('Cancellation unavailable.');
      const next = await response.json() as { state?: unknown };
      if (next.state === 'cancelled' || next.state === 'cancelling' || next.state === 'pending' || next.state === 'reconcile') {
        setStatus({ state: next.state });
      } else {
        // Terminal receipt may have won the race: use the ordinary result lookup.
        setStatus({ state: 'pending' });
      }
    });
  }

  async function requestPreviewTicket() {
    if (!previewDomain || status?.state !== 'preview-ready' || !uuid.test(jobId)) return;
    await action(async () => {
      setTicket(null);
      const response = await fetch(endpoint, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        body: JSON.stringify({ jobId }), signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error('Preview access unavailable.');
      const raw = await response.json() as Partial<PreviewTicket>;
      const expected = 'https://' + jobId + '.' + previewDomain + WORKSPACE_PREVIEW_EXCHANGE_PATH;
      if (raw.action !== expected || typeof raw.code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(raw.code) ||
          typeof raw.expiresAt !== 'number' || !Number.isSafeInteger(raw.expiresAt) || raw.expiresAt <= Date.now()) {
        throw new Error('Invalid preview access receipt.');
      }
      setTicket({ action: raw.action, code: raw.code, expiresAt: raw.expiresAt });
    });
  }

  const tasks: Task[] = previewDomain ? ['run', 'build', 'test', 'preview'] : ['run', 'build', 'test'];
  return <section aria-label="Isolated execution" className="space-y-3 rounded-lg border p-3">
    <h3 className="font-medium">Isolated execution</h3>
    <p className="text-sm text-muted-foreground">Run, build or test an immutable saved revision. {previewDomain ? 'Private previews are temporary and do not publish an application.' : 'These tasks do not publish an application.'}</p>
    {!revisionId ? <p className="text-sm">Save the current revision before starting a task.</p> : null}
    <div className="flex flex-wrap gap-2">
      {tasks.map((task) => (
        <button type="button" key={task} className="rounded border px-3 py-2 capitalize"
          disabled={busy || !revisionId || Boolean(submission) || Boolean(jobId && !terminal)}
          onClick={() => {
            if (revisionId) {
              setJobId(''); setLookup('');
              void submit({ operationKey: crypto.randomUUID(), revisionId, task });
            }
          }}>{task} saved revision</button>
      ))}
    </div>
    {submission ? <button type="button" className="rounded border px-3 py-2" disabled={busy}
      onClick={() => void submit(submission)}>Retry same submission</button> : null}
    <div className="flex flex-wrap items-end gap-2">
      <label className="block text-sm">Task ID
        <input className="block rounded border p-2" value={lookup} disabled={busy || Boolean(submission) || Boolean(jobId && !terminal)}
          maxLength={36} onChange={(event) => setLookup(event.target.value)} />
      </label>
      <button type="button" className="rounded border px-3 py-2" disabled={busy || Boolean(submission) || !uuid.test(lookup)}
        onClick={() => void refresh(lookup)}>Check task status</button>
    </div>
    {jobId && !terminal && status?.state !== 'cancelling' ? <button type="button" className="rounded border px-3 py-2" disabled={busy || Boolean(submission)} onClick={() => void cancel()}>Cancel task</button> : null}
    {jobId ? <p className="break-all text-sm">Current task: {jobId}</p> : null}
    {busy ? <p role="status" className="text-sm">Contacting the execution service…</p> : null}
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    {status?.state === 'preview-ready' && previewDomain ? <div className="space-y-2">
      <p role="status" className="text-sm">Private preview ready. It expires automatically.</p>
      <button type="button" className="rounded border px-3 py-2" disabled={busy} onClick={() => void requestPreviewTicket()}>Get preview access</button>
      {ticket ? <form method="post" action={ticket.action} target="_blank" rel="noopener" onSubmit={(event) => {
        // noreferrer can suppress the Origin header required by the host exchange.
        // No credentials are present in the referring platform URL.
        if (ticket.expiresAt <= Date.now()) { event.preventDefault(); setTicket(null); }
      }}>
        <input type="hidden" name="code" value={ticket.code} />
        <button type="submit" disabled={busy} className="rounded border px-3 py-2">Open private preview in new tab</button>
      </form> : null}
    </div> : null}
    {status?.state === 'pending' ? <p role="status" className="text-sm">Queued or running. Check status for the latest result.</p> : null}
    {status?.state === 'cancelling' ? <p role="status" className="text-sm">Cancellation requested. Waiting for confirmed sandbox revocation.</p> : null}
    {status?.state === 'cancelled' ? <p role="status" className="text-sm">Task cancelled.</p> : null}
    {status?.state === 'reconcile' ? <p role="status" className="text-sm">Awaiting recovery. The execution outcome is not yet confirmed. Do not submit a duplicate task.</p> : null}
    {status?.state === 'completed' || status?.state === 'failed' ? <>
      <p role="status" className="text-sm">{status.result ? status.result.status + ' · ' + status.result.runtimeMs + ' ms' : 'Task failed; no execution result was recorded.'}</p>
      {status.result ? <><pre aria-label="Task output" className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded border p-3 text-xs">{status.result.output || 'No output.'}</pre>
        {status.result.outputTruncated ? <p className="text-sm">Output was truncated at the configured limit.</p> : null}</> : null}
    </> : null}
  </section>;
}

'use client';

import { useRef, useState } from 'react';

type Brief = { id: string; title: string; summary: string; deliverables: string; timeline: string; status: string; createdAt: string };
const blank = { title: '', summary: '', deliverables: '', timeline: '' };
export function StudioBriefIntake({ signedIn, salesEmail }: { signedIn: boolean; salesEmail: string }) {
  const [draft, setDraft] = useState(blank);
  const [briefs, setBriefs] = useState<Brief[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const active = useRef(false);
  const retry = useRef<{ payload: string; key: string } | null>(null);
  const ready = Boolean(draft.title.trim() && draft.summary.trim() && draft.deliverables.trim());
  const emailSafe = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(salesEmail);
  const emailBody = ['Project: ' + draft.title, 'Summary: ' + draft.summary, 'Deliverables: ' + draft.deliverables, 'Timeline: ' + (draft.timeline || 'To be discussed')].join('\n\n');

  async function run(work: () => Promise<void>) {
    if (active.current) return;
    active.current = true; setBusy(true); setMessage('');
    try { await work(); } catch { setMessage('Brief request unavailable. Check your sign-in and the intake limit, then retry.'); }
    finally { active.current = false; setBusy(false); }
  }
  async function load() {
    const response = await fetch('/api/studio/briefs', { cache: 'no-store' });
    if (!response.ok) throw new Error('Briefs unavailable.');
    setBriefs((await response.json() as { briefs: Brief[] }).briefs);
  }
  async function submit() {
    if (!ready || !signedIn) return;
    await run(async () => {
      const payload = JSON.stringify(draft);
      const key = retry.current?.payload === payload ? retry.current.key : crypto.randomUUID();
      retry.current = { payload, key };
      const response = await fetch('/api/studio/briefs', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft, requestKey: key }) });
      if (!response.ok) throw new Error('Brief submission unavailable.');
      const { brief } = await response.json() as { brief: Brief };
      setDraft(blank); retry.current = null;
      setBriefs((current) => [brief, ...current.filter((item) => item.id !== brief.id)]);
      setMessage('Brief received for review. No agreement, charge, production access or job has been created.');
    });
  }
  return <section className="space-y-3 rounded-xl border p-4">
    <h2 className="text-xl font-semibold">Production brief</h2>
    <p className="text-sm text-muted-foreground">Describe the production you need. Do not include confidential media, passwords or sensitive personal information. Our team reviews briefs before proposing any agreement.</p>
    <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label className="block text-sm">Project title<input required maxLength={160} className="w-full rounded border bg-background p-2" disabled={busy} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })}/></label>
      <label className="block text-sm">Production summary<textarea required maxLength={4000} rows={4} className="w-full rounded border bg-background p-2" disabled={busy} value={draft.summary} onChange={(event) => setDraft({ ...draft, summary: event.target.value })}/></label>
      <label className="block text-sm">Requested deliverables<textarea required maxLength={2000} rows={3} className="w-full rounded border bg-background p-2" disabled={busy} value={draft.deliverables} onChange={(event) => setDraft({ ...draft, deliverables: event.target.value })}/></label>
      <label className="block text-sm">Target timeline (optional)<input maxLength={160} className="w-full rounded border bg-background p-2" disabled={busy} value={draft.timeline} onChange={(event) => setDraft({ ...draft, timeline: event.target.value })}/></label>
      {signedIn ? <button type="submit" disabled={busy || !ready} className="rounded border px-3 py-2 text-sm">Submit private brief</button>
        : <p className="text-sm">Sign in with an existing Mkety identity for private tracking, or email your brief. No open generator signup.</p>}
      {emailSafe && ready ? <a className="ml-2 inline-block rounded border px-3 py-2 text-sm" href={'mailto:' + salesEmail + '?subject=' + encodeURIComponent('Mkety Studio production enquiry') + '&body=' + encodeURIComponent(emailBody)}>Prepare email draft</a> : null}
    </form>
    {signedIn ? <button type="button" disabled={busy} className="rounded border px-3 py-2 text-sm" onClick={() => void run(load)}>Refresh my briefs</button> : null}
    {message ? <p role="status" className="text-sm">{message}</p> : null}
    {signedIn ? briefs.map((brief) => <details key={brief.id} className="space-y-2 rounded border p-3 text-sm"><summary className="cursor-pointer font-medium">{brief.title} · {brief.status}</summary>
      <p className="whitespace-pre-wrap break-words">{brief.summary}</p><p className="whitespace-pre-wrap break-words">{brief.deliverables}</p><p>{brief.timeline || 'Timeline to be discussed'}</p><p className="break-all text-xs text-muted-foreground">Reference {brief.id}</p>
    </details>) : null}
  </section>;
}

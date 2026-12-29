'use client';

import { useRef, useState } from 'react';

type Props = { tenantId: string; contractId: string; engagementId: string; projects: Array<{ id: string; name: string }>;
  media: Array<{ artifactId: string; projectId: string; contentType: string; canDownload: boolean }>;
  capabilities: string[]; disabled: boolean };
export function StudioSpeechPanel({ tenantId, contractId, engagementId, projects, media, capabilities, disabled }: Props) {
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const [text, setText] = useState('');
  const [voice, setVoice] = useState('en-US-JennyNeural');
  const [source, setSource] = useState('');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const retry = useRef<{ fingerprint: string; key: string } | null>(null);
  const eligible = media.filter((item) => item.projectId === projectId && item.contentType === 'audio/wav' && item.canDownload);
  async function submit(capability: 'speech-synthesis' | 'transcription') {
    if (lock.current || disabled || !projectId || !capabilities.includes(capability)) return;
    if (capability === 'transcription' && !eligible.some((item) => item.artifactId === source)) return;
    if (!window.confirm('Submit this request using your approved Studio agreement and applicable charges?')) return;
    lock.current = true; setBusy(true); setResult('');
    const input = { tenantId, projectId, contractId, engagementId, capability,
      ...(capability === 'speech-synthesis' ? { text, voice, format: 'wav' } : { artifactId: source }) };
    const fingerprint = JSON.stringify(input);
    const key = retry.current?.fingerprint === fingerprint ? retry.current.key : crypto.randomUUID();
    retry.current = { fingerprint, key };
    try {
      const response = await fetch('/api/studio/speech', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, operationKey: key }) });
      if (!response.ok) throw new Error('Speech request unavailable. Check your approved voice, rights and agreement.');
      const data = await response.json() as { text?: string; artifactId?: string };
      setResult(data.text ?? (data.artifactId ? 'Narration created; rights review required. Reference: ' + data.artifactId : 'No result returned.'));
      retry.current = null;
    } catch (error) { setResult(error instanceof Error ? error.message : 'Speech unavailable.'); }
    finally { lock.current = false; setBusy(false); }
  }
  return <section className="space-y-3 rounded border p-3" aria-label="Studio speech">
    <h3 className="font-semibold">Narration and transcription</h3>
    <label className="block text-sm">Project <select className="rounded border p-2" disabled={busy || disabled} value={projectId} onChange={(event) => { setProjectId(event.target.value); setSource(''); setResult(''); }}>
      {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
    </select></label>
    {capabilities.includes('speech-synthesis') ? <>
      <label className="block text-sm">Narration text <textarea className="block w-full rounded border p-2" disabled={busy || disabled} maxLength={2000} value={text} onChange={(event) => setText(event.target.value)} /></label>
      <label className="block text-sm">Agreement-approved voice <input className="rounded border p-2" disabled={busy || disabled} value={voice} onChange={(event) => setVoice(event.target.value)} /></label>
      <button type="button" className="rounded border px-3 py-2" disabled={busy || disabled || !text.trim() || !projectId} onClick={() => void submit('speech-synthesis')}>Generate WAV narration</button>
    </> : null}
    {capabilities.includes('transcription') ? <>
      <label className="block text-sm">Reviewed PCM WAV <select className="rounded border p-2" disabled={busy || disabled} value={source} onChange={(event) => setSource(event.target.value)}>
        <option value="">Select audio</option>{eligible.map((item) => <option key={item.artifactId} value={item.artifactId}>{item.artifactId}</option>)}
      </select></label>
      <button type="button" className="rounded border px-3 py-2" disabled={busy || disabled || !source} onClick={() => void submit('transcription')}>Transcribe audio</button>
    </> : null}
    {result ? <p role="status" className="whitespace-pre-wrap break-words text-sm">{result}</p> : null}
  </section>;
}

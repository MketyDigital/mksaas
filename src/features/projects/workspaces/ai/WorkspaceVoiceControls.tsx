'use client';

import { useEffect, useRef, useState } from 'react';

import { encodeWorkspaceDictation } from './workspace-dictation-pcm';

type Options = { synthesis: { maxCharacters: number; voice: string; creditsPerCharacter: string } | null; dictation: { maxSeconds: number; creditsPerSecond: string } | null };
export function WorkspaceVoiceControls({ endpoint, latestAnswer, disabled, onTranscript }: {
  endpoint: string; latestAnswer: string; disabled: boolean; onTranscript: (text: string) => void;
}) {
  const [options, setOptions] = useState<Options | null>(null);
  const [error, setError] = useState('');
  const [recording, setRecording] = useState(false);
  const [pending, setPending] = useState(false);
  const [captured, setCaptured] = useState<{ bytes: ArrayBuffer; seconds: number; key: string } | null>(null);
  const [audioUrl, setAudioUrl] = useState('');
  const [audioTranscript, setAudioTranscript] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const recorder = useRef<MediaRecorder | null>(null);
  const microphone = useRef<MediaStream | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audio = useRef('');
  const mounted = useRef(true);
  const active = useRef(false);
  const call = useRef<AbortController | null>(null);
  const readRetry = useRef<{ text: string; key: string } | null>(null);

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void fetch(endpoint, { cache: 'no-store', signal: controller.signal }).then(async (response) => {
      if (response.ok && !controller.signal.aborted) setOptions(await response.json() as Options);
    }).catch(() => {});
    return () => {
      mounted.current = false; controller.abort(); call.current?.abort();
      if (timeout.current) clearTimeout(timeout.current);
      if (recorder.current?.state === 'recording') recorder.current.stop();
      microphone.current?.getTracks().forEach((track) => track.stop());
      if (audio.current) URL.revokeObjectURL(audio.current);
    };
  }, [endpoint]);

  async function prepare(blob: Blob, max: number) {
    let context: AudioContext | undefined;
    try {
      if (!blob.size || blob.size > 12_000_000) throw new Error('Recording too large.');
      context = new AudioContext();
      const decoded = await context.decodeAudioData(await blob.arrayBuffer());
      if (decoded.duration > max || decoded.numberOfChannels > 8 || decoded.length > max * 192000) throw new Error('Recording duration exceeded.');
      const mono = new Float32Array(decoded.length);
      for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
        const samples = decoded.getChannelData(channel);
        for (let i = 0; i < mono.length; i++) mono[i] += samples[i]! / decoded.numberOfChannels;
      }
      const result = encodeWorkspaceDictation(mono, decoded.sampleRate, max);
      if (mounted.current) setCaptured({ ...result, key: crypto.randomUUID() });
    } catch { if (mounted.current) setError('Audio could not be prepared within the approved duration.'); }
    finally { await context?.close().catch(() => {}); active.current = false; if (mounted.current) setPending(false); }
  }

  async function start() {
    if (!options?.dictation || active.current || disabled || !navigator.mediaDevices || typeof MediaRecorder === 'undefined') return;
    active.current = true; setPending(true); setCaptured(null); setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) { stream.getTracks().forEach((track) => track.stop()); return; }
      microphone.current = stream;
      const media = new MediaRecorder(stream);
      recorder.current = media;
      const chunks: Blob[] = [];
      let total = 0;
      const max = options.dictation.maxSeconds;
      media.ondataavailable = (event) => {
        total += event.data.size;
        if (total <= 12_000_000) chunks.push(event.data);
        else if (media.state === 'recording') media.stop();
      };
      media.onstop = async () => {
        if (timeout.current) clearTimeout(timeout.current);
        stream.getTracks().forEach((track) => track.stop());
        if (!mounted.current) return;
        setRecording(false); setPending(true);
        if (total > 12_000_000) { setError('Recording too large.'); active.current = false; setPending(false); return; }
        await prepare(new Blob(chunks, { type: media.mimeType }), max);
      };
      media.onerror = () => { stream.getTracks().forEach((track) => track.stop()); active.current = false;
        if (mounted.current) { setRecording(false); setPending(false); setError('Microphone recording failed.'); } };
      media.start(100);
      setRecording(true); setPending(false);
      timeout.current = setTimeout(() => { if (media.state === 'recording') media.stop(); }, Math.max(100, max * 1000 - 250));
    } catch { microphone.current?.getTracks().forEach((track) => track.stop()); active.current = false; setPending(false); setError('Microphone unavailable.'); }
  }

  async function send(kind: 'read-aloud' | 'dictation') {
    if (active.current || disabled) return;
    const text = excerpt.trim();
    if (kind === 'read-aloud' && (!options?.synthesis || !/^[A-Za-z0-9 .,!?;:()\-]+$/.test(text) || text.length > options.synthesis.maxCharacters)) {
      setError('Select supported plain ASCII text within the approved character limit.'); return;
    }
    if (kind === 'dictation' && !captured) return;
    const previous = readRetry.current;
    const key = kind === 'dictation' ? captured!.key : previous?.text === text ? previous.key : crypto.randomUUID();
    if (kind === 'read-aloud') readRetry.current = { text, key };
    active.current = true; setPending(true); setError('');
    const controller = new AbortController(); call.current = controller;
    try {
      const response = await fetch(endpoint, { method: 'POST', signal: controller.signal, headers: {
        'Content-Type': kind === 'dictation' ? 'audio/wav' : 'text/plain',
        'x-workspace-voice-kind': kind, 'x-workspace-voice-operation': key,
      }, body: kind === 'dictation' ? captured!.bytes : text });
      if (!response.ok) throw new Error('Voice unavailable.');
      if (kind === 'dictation') {
        const { text: transcript } = await response.json() as { text: string };
        if (mounted.current) { onTranscript(transcript); setCaptured(null); }
      } else {
        const url = URL.createObjectURL(await response.blob());
        if (!mounted.current) { URL.revokeObjectURL(url); return; }
        if (audio.current) URL.revokeObjectURL(audio.current);
        audio.current = url; setAudioUrl(url); setAudioTranscript(text); readRetry.current = null;
      }
    } catch { if (mounted.current) setError('Voice request did not complete. The same operation cannot dispatch again. Start a new explicit request only if needed.'); }
    finally { active.current = false; call.current = null; if (mounted.current) setPending(false); }
  }
  if (!options?.synthesis && !options?.dictation) return null;
  return <div className="space-y-2 rounded border p-3 text-sm">
    <p className="font-medium">Metered voice · Azure Speech</p>
    <p className="text-xs text-muted-foreground">Only explicit voice actions use MKredit. Recordings stay on your device until you select Transcribe. Audio is not added to saved history; review the transcript before sending it.</p>
    {options.synthesis ? <div className="space-y-2">
      <p className="text-xs">{options.synthesis.creditsPerCharacter} credits per character, rounded up per operation.</p>
      <button type="button" disabled={disabled || pending || recording || !latestAnswer} onClick={() => setExcerpt(latestAnswer.slice(0, options.synthesis!.maxCharacters))}>Use latest answer for read-aloud</button>
      <textarea aria-label="Read-aloud text" value={excerpt} maxLength={options.synthesis.maxCharacters} onChange={(event) => setExcerpt(event.target.value)}
        disabled={disabled || pending || recording} className="w-full rounded border bg-background p-2" />
      <button type="button" disabled={disabled || pending || recording || !excerpt.trim()} onClick={() => void send('read-aloud')}>Generate read-aloud audio</button>
      {audioUrl ? <div className="space-y-1">
        {/* Read-aloud is the exact text shown in the transcript below. */}
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <audio controls src={audioUrl} aria-label="Generated read-aloud audio" aria-describedby="workspace-voice-transcript" />
        <p id="workspace-voice-transcript" className="whitespace-pre-wrap text-xs">{audioTranscript}</p>
      </div> : null}
    </div> : null}
    {options.dictation ? <div className="space-y-2">
      <p className="text-xs">{options.dictation.creditsPerSecond} credits per whole second, rounded up per operation.</p>
      {recording ? <button type="button" onClick={() => recorder.current?.stop()}>Stop recording</button> :
        <button type="button" disabled={disabled || pending} onClick={() => void start()}>Record dictation (up to {options.dictation.maxSeconds}s)</button>}
      <label className="block">Or select a short audio file<input type="file" accept="audio/*" disabled={disabled || pending || recording}
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (!file || active.current) return;
          active.current = true; setCaptured(null); setError(''); setPending(true); void prepare(file, options.dictation!.maxSeconds); }} /></label>
      {captured ? <><button type="button" disabled={disabled || pending} onClick={() => void send('dictation')}>Transcribe {captured.seconds}s</button>
        <button type="button" disabled={pending} className="ml-2" onClick={() => setCaptured(null)}>Discard recording</button></> : null}
    </div> : null}
    {pending ? <button type="button" disabled={!call.current} onClick={() => call.current?.abort()}>Cancel voice request</button> : null}
    {error ? <p role="alert" className="text-destructive">{error}</p> : null}
  </div>;
}

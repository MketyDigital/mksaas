'use client';

import { useEffect, useRef, useState } from 'react';

import { uploadStudioVideo } from './studio-direct-video-upload';
import { persistentStudioUpload, type StudioUploadProgress, uploadStudioResumable } from './studio-resumable-upload';
import { StudioBriefIntake } from './StudioBriefIntake';
import { StudioSpeechPanel } from './StudioSpeechPanel';
import { StudioVideoRequestPanel } from './StudioVideoRequestPanel';

type Agreement = { contractId: string; engagementId: string; tenantName: string; version: number; status: string; role: 'signatory' | 'member'; active: boolean; endsAt: string };
type Media = { artifactId: string; projectId: string; contentType: string; byteLength: number; canDownload: boolean; canRangePreview?: boolean; canStreamDownload?: boolean };
type UploadAllowance = { totalBytes: string; maxFiles: number; maxFileBytes: number; used: { bytes: string; files: string } };
type Detail = { jobs?: Array<{ id: string; projectId: string; capability: string; status: 'queued' | 'leased' | 'reconcile' | 'completed' | 'failed'; approvedAt: string }>; uploadsEnabled?: boolean; directMediaEnabled?: boolean; resumableUploadsEnabled?: boolean; uploadResumeScope?: string; videoMediaEnabled?: boolean; videoRequestsEnabled?: boolean; uploadAllowance?: UploadAllowance | null; agreement: Agreement; projects: Array<{ id: string; name: string }>; media: Media[]; activity: Array<{ id: string; capability: string; status: string }>; tenantId?: string; capabilities?: string[] };
type Terms = { studioTrial?: { maxAttempts: number; maxDurationMs: number; modes: string[] }; studioPromotionPercent?: number; studioUploads?: { totalBytes: string; maxFiles: number; maxFileBytes: number }; parties: string; legalVersion: string; rightsAndData: string; serviceAndCancellation: string; currency: string; commitmentMinor: string; minimumFundingMinor: string; serviceFeeMinor: string; spendingLimitMinor: string; startsAt: string; endsAt: string; fundingMode: string; engagementType: string; rateVersion: string; capabilities: string[]; signatorySubject: string; memberSubjects?: string[]; studioProjectIds?: string[] };
type Contract = { termsHash?: string; status?: string; terms?: Terms };

export function StudioPortalClient({ briefsEnabled, salesEmail, speechEnabled = false }: { briefsEnabled: boolean; salesEmail: string; speechEnabled?: boolean }) {
  const [agreements, setAgreements] = useState<Agreement[]>([]);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [contract, setContract] = useState<Contract | null>(null);
  const [funding, setFunding] = useState('');
  const [busy, setBusy] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [message, setMessage] = useState('');
  const [truncated, setTruncated] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [uploadProject, setUploadProject] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview,setPreview]=useState<{artifactId:string;url:string;contractId:string}|null>(null);
  useEffect(()=>()=>{if(preview?.url.startsWith('blob:'))URL.revokeObjectURL(preview.url);},[preview]);
  const uploadRetry = useRef<{ file: File; projectId: string; contractId: string; key: string; resumable: boolean; progress: StudioUploadProgress; save?: () => void; clear?: () => void } | null>(null);
  const lock = useRef(false);

  async function exclusive(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setMessage('');
    try { await work(); } catch { setMessage('Studio could not complete this request. Refresh your agreements and try again.'); }
    finally { setBusy(false); lock.current = false; }
  }
  async function loadAgreements() {
    const response = await fetch('/api/studio/portal', { cache: 'no-store' });
    if (response.status === 401) {
      setPreview(null); setSignedIn(false); setAgreements([]); setDetail(null); setContract(null); return;
    }
    if (!response.ok) throw new Error('Portal unavailable');
    const result = await response.json() as { agreements: Agreement[]; truncated: boolean };
    setSignedIn(true); setAgreements(result.agreements); setTruncated(result.truncated);
  }
  function target(agreement: Agreement) {
    return { engagementId: agreement.engagementId, contractId: agreement.contractId };
  }
  async function open(agreement: Agreement) {
    setPreview(null); setDetail(null); setContract(null); setFunding(''); setReviewed(false); setUploadProject(''); setFile(null); uploadRetry.current = null;
    const response = await fetch('/api/studio/portal?contractId=' + encodeURIComponent(agreement.contractId), { cache: 'no-store' });
    if (!response.ok) throw new Error('Agreement unavailable');
    const result = await response.json() as Detail;
    if (result.agreement.role === 'signatory') {
      const offer = await fetch('/api/studio/contracts?' + new URLSearchParams(target(result.agreement)), { cache: 'no-store' });
      if (!offer.ok) throw new Error('Contract unavailable');
      setContract(await offer.json() as Contract);
    }
    setDetail(result); setUploadProject(result.projects[0]?.id ?? '');
  }
  async function respond(operation: 'accept' | 'reject') {
    if (!detail || !contract?.termsHash || !reviewed) return;
    await exclusive(async () => {
      const response = await fetch('/api/studio/contracts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...target(detail.agreement), operation, hash: contract.termsHash }) });
      if (!response.ok) throw new Error('Contract action unavailable');
      setDetail(null); setContract(null); await loadAgreements();
      setMessage('Agreement response recorded. Funding and operator provisioning are separate steps.');
    });
  }
  async function checkout() {
    if (!detail || !/^[1-9][0-9]{0,15}$/.test(funding)) return;
    await exclusive(async () => {
      const response = await fetch('/api/studio/contracts', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...target(detail.agreement), operation: 'checkout', amountMinor: funding }) });
      if (!response.ok) throw new Error('Checkout unavailable');
      const { url } = await response.json() as { url: string };
      const destination = new URL(url);
      if (destination.protocol !== 'https:' || destination.username || destination.password) throw new Error('Checkout unavailable');
      window.location.assign(destination.toString());
    });
  }
  async function download(item: Media) {
    if (!detail?.tenantId || !item.canDownload) return;
    await exclusive(async () => {
      const response = await fetch('/api/studio/media', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...target(detail.agreement), tenantId: detail.tenantId, projectId: item.projectId, artifactId: item.artifactId }) });
      if (!response.ok) throw new Error('Media unavailable');
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url; anchor.download = 'studio-' + item.artifactId + (item.contentType === 'image/png' ? '.png' : item.contentType === 'audio/wav' ? '.wav' : item.contentType === 'video/mp4' ? '.mp4' : '.mp3');
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }
  async function previewVideo(item:Media){
    if(!detail?.tenantId||item.contentType!=='video/mp4')return;
    if(item.canRangePreview){
      const query=new URLSearchParams({...target(detail.agreement),tenantId:detail.tenantId,projectId:item.projectId,artifactId:item.artifactId});
      setPreview({artifactId:item.artifactId,contractId:detail.agreement.contractId,url:'/api/studio/media/range?'+query});
      return;
    }
    if(!item.canDownload||item.byteLength>24_000_000)return;
    const agreement=detail.agreement;
    const tenantId=detail.tenantId;
    await exclusive(async()=>{
      setPreview(null);
      const response=await fetch('/api/studio/media',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...target(agreement),tenantId,projectId:item.projectId,artifactId:item.artifactId})});
      if(!response.ok||response.headers.get('content-type')!=='video/mp4')throw new Error('Preview unavailable');
      const blob=await response.blob();
      if(blob.size!==item.byteLength||blob.size>24000000)throw new Error('Preview unavailable');
      setPreview({artifactId:item.artifactId,contractId:agreement.contractId,url:URL.createObjectURL(blob)});
    });
  }
  async function upload() {
    if (!detail?.uploadsEnabled || !detail.uploadAllowance || !file || !uploadProject) return;
    const agreement = detail.agreement;
    const selectedFile = file;
    await exclusive(async () => {
      if (selectedFile.size < 1 || selectedFile.size > detail.uploadAllowance!.maxFileBytes) throw new Error('File size');
      if (selectedFile.type === 'video/mp4' && detail.directMediaEnabled) {
        if (!detail.uploadResumeScope) throw new Error('Upload scope unavailable');
        let storage: Storage | undefined;
        try { storage = window.localStorage; } catch { /* optional */ }
        const result = await uploadStudioVideo({ file: selectedFile, scope: { ...target(agreement), projectId: uploadProject, resumeScope: detail.uploadResumeScope },
          signal: new AbortController().signal, storage, onProgress: setMessage });
        await open(agreement);
        setMessage(result.status === 'promoted' ? 'Video verified; awaiting rights review.' : 'Video staged; private verification is pending.');
        return;
      }
      if (selectedFile.size < 1 || selectedFile.size > detail.uploadAllowance!.maxFileBytes ||
          (selectedFile.size > 24_000_000 && (!detail.resumableUploadsEnabled || selectedFile.type !== 'video/mp4'))) throw new Error('File size');
      const prior = uploadRetry.current;
      const reusable = prior?.file === selectedFile && prior.projectId === uploadProject && prior.contractId === agreement.contractId;
      let local: Storage | undefined;
      try { local = window.localStorage; } catch { /* optional local cursor */ }
      const resumable = detail.resumableUploadsEnabled === true && selectedFile.size > 2_000_000;
      const saved = !reusable && resumable && detail.uploadResumeScope
        ? await persistentStudioUpload(selectedFile,detail.uploadResumeScope,uploadProject,local) : undefined;
      const attempt = reusable ? prior : { file: selectedFile, projectId: uploadProject, contractId: agreement.contractId,
        resumable, key:saved?.key??crypto.randomUUID(), progress:saved?.progress??{nextBlock:0},
        save:saved?.save,clear:saved?.clear };
      uploadRetry.current = attempt;
      const headers = { 'x-studio-contract': agreement.contractId, 'x-studio-engagement': agreement.engagementId,
        'x-studio-project': uploadProject, 'x-studio-upload-key': attempt.key };
      let receipt: { artifactId: string };
      if (attempt.resumable) {
        try {
          receipt = await uploadStudioResumable(selectedFile, headers, attempt.progress, (done, total) => {
            attempt.save?.();
            setMessage('Uploading media: ' + done + ' of ' + total + ' blocks verified.');
          });
        } catch (error) { attempt.save?.(); throw error; }
      } else {
        const response = await fetch('/api/studio/uploads', { method: 'POST', headers: {
          ...headers, 'Content-Type': selectedFile.type,
        }, body: selectedFile });
        if (!response.ok) throw new Error('Upload unavailable');
        receipt = await response.json() as { artifactId: string };
      }
      attempt.clear?.(); uploadRetry.current = null; await open(agreement);
      setMessage('Upload verified. Artifact ' + receipt.artifactId + ' awaits rights review before use.');
    });
  }
  const terms = contract?.terms;
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-6 md:p-10">
      <header className="space-y-3 border-b pb-6">
        <p className="text-sm font-semibold uppercase tracking-widest text-muted-foreground">Mkety Studio</p>
        <h1 className="text-3xl font-semibold">Your production workspace</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">Contract-based access for approved customers. No open generator signup. Agreements, project access and production rights are provisioned separately.</p>
        <div className="flex flex-wrap gap-3">
          <a className="rounded-lg bg-primary px-4 py-2 text-primary-foreground" href="/api/studio/auth/start">Sign in to Studio</a>
          <a className="rounded-lg border px-4 py-2" href="https://mkety.com/contact">Request a production consultation</a>
          <button className="rounded-lg border px-4 py-2" disabled={busy} onClick={() => void exclusive(async () => { setPreview(null); setDetail(null); setContract(null); await loadAgreements(); })}>Load my agreements</button>
        </div>
      </header>
      {message ? <p role="status" className="rounded-lg border p-3 text-sm">{message}</p> : null}
      {briefsEnabled ? <StudioBriefIntake key={signedIn ? 'signed-in' : 'public'} signedIn={signedIn} salesEmail={salesEmail} /> : null}
      {signedIn ? <section className="space-y-3">
        <h2 className="text-xl font-semibold">Agreements</h2>
        {agreements.length === 0 ? <p className="text-sm">No eligible agreement is assigned to this identity. Contact your account team.</p> : null}
        {truncated ? <p className="text-sm">Showing up to 50 recent agreement versions.</p> : null}
        <div className="grid gap-3 md:grid-cols-2">
          {agreements.map((item) => <button key={item.contractId} disabled={busy} className="space-y-1 rounded-xl border p-4 text-left" onClick={() => void exclusive(() => open(item))}>
            <p className="font-semibold">{item.tenantName} · agreement v{item.version}</p>
            <p className="text-sm">{item.status} · {item.role}</p>
          </button>)}
        </div>
      </section> : null}
      {detail ? <section className="space-y-6 rounded-xl border p-4 md:p-6">
        <h2 className="text-xl font-semibold">{detail.agreement.tenantName} · v{detail.agreement.version}</h2>
        <p className="text-sm">Status: {detail.agreement.status}{detail.agreement.active ? ' · provisioned' : ' · work unavailable'}</p>
        {terms ? <div className="space-y-3">
          <h3 className="font-semibold">Agreement terms</h3>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            {Object.entries(terms).map(([key, value]) => <div key={key} className="break-words rounded border p-2"><dt className="font-medium">{key}</dt><dd className="whitespace-pre-wrap">{Array.isArray(value) ? value.join(', ') : typeof value === 'object' ? JSON.stringify(value) : value}</dd></div>)}
          </dl>
          <p className="break-all text-xs">Terms hash: {contract?.termsHash}</p>
          {contract?.status === 'offered' ? <div className="space-y-2">
            <label className="block text-sm"><input type="checkbox" checked={reviewed} disabled={busy} onChange={(event) => setReviewed(event.target.checked)} /> I have reviewed this exact agreement version.</label>
            <button className="rounded border px-3 py-2" disabled={busy || !reviewed} onClick={() => void respond('accept')}>Accept agreement</button>
            <button className="ml-2 rounded border px-3 py-2" disabled={busy || !reviewed} onClick={() => void respond('reject')}>Reject agreement</button>
          </div> : null}
          {terms.studioTrial ? <p className="text-sm">Complimentary trial. No payment required. Your account team will activate the accepted trial and issue a separate paid agreement when you are ready.</p> : null}
          {terms.currency === 'USD' && !terms.studioTrial && ['accepted', 'active'].includes(contract?.status ?? '') ? <div className="space-y-2">
            <label className="block text-sm">Funding amount in USD cents (100 = $1)
              <input className="ml-2 rounded border bg-background p-2" inputMode="numeric" value={funding} maxLength={16} disabled={busy} onChange={(event) => setFunding(event.target.value)} />
            </label>
            <button className="rounded border px-3 py-2" disabled={busy || !/^[1-9][0-9]{0,15}$/.test(funding)} onClick={() => void checkout()}>Open payment checkout</button>
          </div> : null}
        </div> : null}
        {detail.agreement.active ? <>
          <div className="space-y-2"><h3 className="font-semibold">Approved projects</h3>
            {detail.projects.length ? detail.projects.map((project) => <p key={project.id} className="rounded border p-3 text-sm">{project.name}</p>) : <p className="text-sm">No projects have been assigned.</p>}
          </div>
          <div className="space-y-2"><h3 className="font-semibold">Private media library</h3>
            <p className="text-sm text-muted-foreground">Only reviewed media for this agreement is shown. New uploads require a scoped agreement allowance and separate rights review.</p>
            {detail.uploadAllowance && detail.uploadsEnabled ? <div className="space-y-2 rounded border p-3 text-sm">
              <p>Upload volume reserved: {detail.uploadAllowance.used.bytes} / {detail.uploadAllowance.totalBytes} bytes · {detail.uploadAllowance.used.files} / {detail.uploadAllowance.maxFiles} files. Pending and retired uploads count for this agreement.</p>
              <label className="block">Project <select className="rounded border bg-background p-2" disabled={busy} value={uploadProject} onChange={(event) => setUploadProject(event.target.value)}>
                {detail.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select></label>
              <label className="block">Private media (PNG, WAV, MP3, FLAC{detail.videoMediaEnabled ? ', MP4' : ''}; max {detail.uploadAllowance.maxFileBytes} bytes)
                <input key={detail.agreement.contractId + ':' + detail.uploadAllowance.used.files} type="file" accept={"image/png,audio/wav,audio/mpeg,audio/flac" + (detail.videoMediaEnabled ? ",video/mp4" : "")} disabled={busy} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
              </label>
              <button className="rounded border px-3 py-2" disabled={busy || !file || !uploadProject} onClick={() => void upload()}>Upload privately</button>
            </div> : <p className="text-sm">New uploads are unavailable for this agreement.</p>}
            {detail.media.map((item) => <div key={item.artifactId} className="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm">
              <span>{detail.projects.find(({ id }) => id === item.projectId)?.name} · {item.contentType} · {item.byteLength.toLocaleString()} bytes</span>
              {item.contentType==='video/mp4'&&(item.canRangePreview||(item.canDownload&&item.byteLength<=24_000_000))?<button type="button" disabled={busy} className="rounded border px-3 py-1" onClick={()=>void previewVideo(item)}>Preview</button>:null}
              {item.canStreamDownload && detail.tenantId && !busy ? <a className="rounded border px-3 py-1" href={'/api/studio/media/range?' + new URLSearchParams({ ...target(detail.agreement), tenantId: detail.tenantId, projectId: item.projectId, artifactId: item.artifactId, download: '1' })}>Download</a>
                : <button disabled={busy || !item.canDownload} className="rounded border px-3 py-1" onClick={() => void download(item)}>Download</button>}
            </div>)}
          </div>
          {preview?.contractId===detail.agreement.contractId&&detail.media.some(item=>item.artifactId===preview.artifactId&&(item.canDownload||item.canRangePreview))?<section className="space-y-2 rounded border p-3">
            <h3 className="font-semibold">Private video preview</h3>
            <p className="text-sm">The original approved clip may not yet contain captions. No public link is created.</p>
            {/* This is a preview of the approved original, not a generated caption track. Caption production belongs to the media processing phase. */}
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <video key={preview.artifactId} src={preview.url} controls preload="metadata" className="max-h-96 w-full rounded" />
            <button type="button" className="rounded border px-3 py-1" onClick={()=>setPreview(null)}>Close preview</button>
          </section>:null}
          {speechEnabled && detail.tenantId && detail.capabilities?.some((capability) => ['speech-synthesis', 'transcription'].includes(capability)) ?
            <StudioSpeechPanel key={detail.agreement.contractId} tenantId={detail.tenantId} contractId={detail.agreement.contractId} engagementId={detail.agreement.engagementId} projects={detail.projects} media={detail.media} capabilities={detail.capabilities} disabled={busy} /> : null}
          {detail.videoRequestsEnabled&&detail.capabilities?.includes('video-generation')?<StudioVideoRequestPanel key={detail.agreement.contractId} contractId={detail.agreement.contractId} projects={detail.projects} media={detail.media} disabled={busy}/>:null}
          <div className="space-y-2"><h3 className="font-semibold">Production job status</h3>
            <p className="text-sm text-muted-foreground">Only jobs linked to this agreement and with current reviewed source rights are shown. Refresh to retrieve the latest state.</p>
            <button type="button" disabled={busy} className="rounded border px-3 py-2 text-sm" onClick={() => void exclusive(() => open(detail.agreement))}>Refresh agreement and job status</button>
            {detail.jobs?.length ? detail.jobs.map((job) => <div key={job.id} className="rounded border p-3 text-sm">
              <p className="font-medium">{detail.projects.find(({ id }) => id === job.projectId)?.name} · {job.capability}</p>
              <p>{({ queued: 'Queued', leased: 'Processing', reconcile: 'Awaiting reconciliation', completed: 'Completed', failed: 'Failed' })[job.status]}</p>
              <p className="break-all text-xs text-muted-foreground">Reference {job.id}</p>
            </div>) : <p className="text-sm">No reviewed jobs are available for this agreement.</p>}
          </div>
          <div className="space-y-2"><h3 className="font-semibold">Contract usage activity</h3>
            <p className="text-sm text-muted-foreground">This is usage reservation status, not live queue progress.</p>
            {detail.activity.map((item) => <p className="rounded border p-2 text-sm" key={item.id}>{item.capability} · {item.status}</p>)}
          </div>
        </> : null}
      </section> : null}
    </div>
  );
}

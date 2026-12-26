'use client';

import { useRef, useState } from 'react';

type Item={id:string;projectId:string;mode:string;status:string;createdAt:string};
type Media={artifactId:string;projectId:string;contentType:string};
export function StudioVideoRequestPanel({contractId,projects,media,disabled}:{contractId:string;projects:Array<{id:string;name:string}>;media:Media[];disabled:boolean}){
  const [projectId,setProjectId]=useState(projects[0]?.id??'');
  const [mode,setMode]=useState('text');
  const [artifactId,setArtifactId]=useState('');
  const [prompt,setPrompt]=useState('');
  const [duration,setDuration]=useState('5');
  const [ratio,setRatio]=useState('16:9');
  const [resolution,setResolution]=useState('720p');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [items,setItems]=useState<Item[]>([]);
  const [quote,setQuote]=useState<{key:string;estimate:{currency:string;maxReservedMinor:string;rateVersion:string}|null}|null>(null);
  const quoteKey=JSON.stringify([projectId,mode,duration,resolution]);
  const lock=useRef(false);
  const retry=useRef<{payload:string;key:string}|null>(null);
  const available=media.filter(item=>item.projectId===projectId&&(mode==='image'?item.contentType==='image/png':mode==='audio'?['audio/wav','audio/mpeg','audio/flac'].includes(item.contentType):mode==='video'?item.contentType==='video/mp4':false));
  async function load(){
    const response=await fetch('/api/studio/video-requests?contractId='+encodeURIComponent(contractId),{cache:'no-store'});
    if(!response.ok)throw new Error('Unavailable');
    setItems((await response.json() as {requests:Item[]}).requests);
  }
  async function run(work:()=>Promise<void>){
    if(lock.current||disabled)return;
    lock.current=true;setBusy(true);setMessage('');
    try{await work();}catch{setMessage('Video request unavailable. Check the current agreement, source rights and intake allowance.');}finally{lock.current=false;setBusy(false);}
  }
  async function estimate(){
    await run(async()=>{
      const params=new URLSearchParams({contractId,projectId,mode,resolution,durationMs:String(Number(duration)*1000),estimate:'true'});
      const response=await fetch('/api/studio/video-requests?'+params,{cache:'no-store'});
      if(!response.ok)throw new Error('Unavailable');
      const result=await response.json() as {estimate:{currency:string;maxReservedMinor:string;rateVersion:string}|null};
      setQuote({key:quoteKey,estimate:result.estimate});
    });
  }
  async function submit(){
    await run(async()=>{
      const body={contractId,projectId,mode,prompt,resolution,durationMs:Number(duration)*1000,aspectRatio:ratio,...(mode!=='text'?{artifactId}:{})};
      const payload=JSON.stringify(body);
      const key=retry.current?.payload===payload?retry.current.key:crypto.randomUUID();
      retry.current={payload,key};
      const response=await fetch('/api/studio/video-requests',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,operationKey:key})});
      if(!response.ok)throw new Error('Unavailable');
      retry.current=null;setPrompt('');setMessage('Request submitted for production review. No GPU job or charge has been created.');
      await load();
    });
  }
  return <section className="space-y-2 rounded border p-3 text-sm">
    <h3 className="font-semibold">Video production request</h3>
    <p>Requests require an agreement-specific review, rights checks and approved inference capacity before execution. Source video duration must match the actual clip.</p>
    <form className="space-y-2" onSubmit={event=>{event.preventDefault();void submit();}}>
      <label className="block">Project<select className="w-full rounded border bg-background p-2" value={projectId} disabled={busy||disabled} onChange={e=>{setProjectId(e.target.value);setArtifactId('');}}>{projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label className="block">Mode<select className="w-full rounded border bg-background p-2" value={mode} disabled={busy||disabled} onChange={e=>{setMode(e.target.value);setArtifactId('');}}>{['text','image','audio','video'].map(value=><option key={value} value={value}>{value}-to-video</option>)}</select></label>
      {mode!=='text'?<label className="block">Reviewed source<select required className="w-full rounded border bg-background p-2" value={artifactId} disabled={busy||disabled} onChange={e=>setArtifactId(e.target.value)}><option value="">Choose media</option>{available.map(item=><option key={item.artifactId} value={item.artifactId}>{item.contentType} · {item.artifactId}</option>)}</select></label>:null}
      <label className="block">Production prompt<textarea required maxLength={4000} rows={4} className="w-full rounded border bg-background p-2" disabled={busy||disabled} value={prompt} onChange={e=>setPrompt(e.target.value)}/></label>
      <label className="block">{mode==='video'?'Source duration (seconds)':'Requested duration (seconds)'}<input required type="number" min={1} max={30} step={1} className="w-full rounded border bg-background p-2" disabled={busy||disabled} value={duration} onChange={e=>setDuration(e.target.value)}/></label>
      <label className="block">Resolution<select className="w-full rounded border bg-background p-2" value={resolution} disabled={busy||disabled} onChange={e=>setResolution(e.target.value)}><option value="720p">Standard HD (720p)</option><option value="1080p">Full HD (1080p)</option></select></label>
      <label className="block">Aspect ratio<select className="w-full rounded border bg-background p-2" value={ratio} disabled={busy||disabled} onChange={e=>setRatio(e.target.value)}>{['16:9','9:16','1:1'].map(value=><option key={value}>{value}</option>)}</select></label>
      <button type="button" className="mr-2 rounded border px-3 py-2" disabled={busy||disabled||!projectId||!Number.isInteger(Number(duration))||Number(duration)<1||Number(duration)>30} onClick={()=>void estimate()}>Estimate maximum reservation</button>
      {quote?.key===quoteKey?<p className="text-sm">{quote.estimate?<>Maximum estimated reservation: {quote.estimate.maxReservedMinor} {quote.estimate.currency} minor units{quote.estimate.currency==='USD'?' (cents)':''} · rate {quote.estimate.rateVersion}. This is not a quote guarantee or charge; Ops must confirm the route and available agreement funding before execution.</>:'No enabled pricing policy matches this request yet. Request review remains available.'}</p>:null}
      <button type="submit" className="rounded border px-3 py-2" disabled={busy||disabled||!projectId||!prompt.trim()||(mode!=='text'&&!artifactId)}>Submit for review</button>
    </form>
    <button type="button" disabled={busy||disabled} onClick={()=>void run(load)}>Refresh my requests</button>
    {message?<p role="status">{message}</p>:null}
    {items.map(item=><p key={item.id} className="break-all border-t py-2">{item.mode}-to-video · {item.status} · {item.id}</p>)}
  </section>;
}

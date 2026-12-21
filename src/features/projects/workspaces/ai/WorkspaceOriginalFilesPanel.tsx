'use client';

import { useRef, useState } from 'react';

type Original={id:string;name:string;byteLength:number;readyAt:string|null};
export function WorkspaceOriginalFilesPanel({endpoint,disabled,onSource}:{endpoint:string;disabled:boolean;onSource:(source:{name:string;content:string})=>void}){
  const [files,setFiles]=useState<Original[]>([]);
  const [file,setFile]=useState<File|null>(null);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [offset,setOffset]=useState(0);
  const [next,setNext]=useState<number|null>(null);
  const lock=useRef(false);
  const retry=useRef<{file:File;key:string}|null>(null);
  async function run(work:()=>Promise<void>){
    if(lock.current||disabled)return;
    lock.current=true;setBusy(true);setMessage('');
    try{await work();}catch{setMessage('Original file request unavailable. Check your quota, access or storage readiness.');}finally{lock.current=false;setBusy(false);}
  }
  async function load(page:number){
    const response=await fetch(endpoint+'?offset='+page,{cache:'no-store'});
    if(!response.ok)throw new Error('Unavailable');
    const result=await response.json() as {files:Original[];nextOffset:number|null};
    setFiles(result.files);setNext(result.nextOffset);setOffset(page);
  }
  async function upload(){
    if(!file||file.size<1||file.size>8000000)return;
    await run(async()=>{
      const key=retry.current?.file===file?retry.current.key:crypto.randomUUID();
      retry.current={file,key};
      const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/octet-stream','x-workspace-filename':encodeURIComponent(file.name),'x-workspace-upload-key':key},body:file});
      if(!response.ok)throw new Error('Unavailable');
      retry.current=null;setFile(null);setMessage('Original stored privately. No extraction or model call was performed.');await load(0);
    });
  }
  return <section className="space-y-2 rounded border p-2 text-sm">
    <h3 className="font-semibold">Private original documents</h3>
    <p>Store original files up to 8 MB. Files are downloaded as attachments, never rendered or executed. Extraction remains limited to 2 MB; larger originals can be retained and downloaded.</p>
    <label className="block">Choose document<input type="file" accept=".pdf,.docx,.xlsx,.zip,.csv,.txt,.md,.json,.xml,.yaml,.html,.css,.js,.ts" disabled={busy||disabled} onChange={event=>{setFile(event.target.files?.[0]??null);event.target.value='';}}/></label>
    {file?<p>{file.name} · {file.size} bytes</p>:null}
    <button type="button" disabled={busy||disabled||!file||file.size>8000000} onClick={()=>void upload()}>Store original</button>
    <button type="button" className="ml-3" disabled={busy||disabled} onClick={()=>void run(()=>load(0))}>Refresh originals</button>
    {message?<p role="status">{message}</p>:null}
    {files.map(item=><div key={item.id} className="flex flex-wrap items-center gap-2 border-t py-2">
      <span className="break-all">{item.name} · {item.byteLength} bytes · {item.readyAt?'Ready':'Pending verification'}</span>
      {item.readyAt?<a href={endpoint+'?id='+encodeURIComponent(item.id)} className="underline">Download</a>:null}
      <button type="button" disabled={busy||disabled||!item.readyAt||item.byteLength>2000000} onClick={()=>void run(async()=>{
        const response=await fetch(endpoint+'?extract='+encodeURIComponent(item.id),{method:'POST'});
        if(!response.ok)throw new Error('Unavailable');
        onSource((await response.json() as {source:{name:string;content:string}}).source);
      })}>Extract and attach</button>
      <button type="button" disabled={busy||disabled} onClick={()=>{if(window.confirm('Hide this copy and request retention review? Storage remains retained and counted until independently verified physical purge. Chat extracts are separate.'))void run(async()=>{const response=await fetch(endpoint+'?id='+encodeURIComponent(item.id),{method:'DELETE'});if(!response.ok)throw new Error('Unavailable');await load(offset);});}}>Hide</button>
    </div>)}
    {offset>0?<button type="button" disabled={busy||disabled} onClick={()=>void run(()=>load(Math.max(0,offset-50)))}>Previous</button>:null}
    {next!==null?<button type="button" disabled={busy||disabled} onClick={()=>void run(()=>load(next))}>Next</button>:null}
  </section>;
}

'use client';

import { useState } from 'react';

type Connection={id:string;owner:string;repository:string;repositoryId:string};
export function WorkspaceGithubPanel({endpoint,onSource}:{endpoint:string;onSource:(source:{name:string;content:string})=>void}){
  const [connection,setConnection]=useState<Connection|null>(null);
  const [canManage,setCanManage]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [config,setConfig]=useState({appId:'',installationId:'',repositoryId:'',owner:'',repository:'',privateKey:''});
  const [commit,setCommit]=useState('');
  const [base,setBase]=useState('');
  const [path,setPath]=useState('');
  const [result,setResult]=useState<unknown>(null);
  async function run(work:()=>Promise<void>){if(busy)return;setBusy(true);setError('');try{await work();}catch{setError('GitHub operation unavailable. Verify the project App installation and permissions.');}finally{setBusy(false);}}
  async function load(){const response=await fetch(endpoint,{cache:'no-store'});if(!response.ok)throw new Error();const data=await response.json() as {connection:Connection|null;canManage:boolean};setConnection(data.connection);setCanManage(data.canManage);}
  async function action(operation:string,input?:unknown){const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation,input})});if(!response.ok)throw new Error();return response.json() as Promise<{result?:unknown}>;}
  async function read(actionName:string){const input=actionName==='tree'?{action:actionName,...(commit?{commit}:{})}:actionName==='compare'?{action:actionName,base,head:commit}:actionName==='file'?{action:actionName,commit,path}:{action:actionName,commit};const data=await action('read',input);setResult(data.result);if(actionName==='tree'&&data.result&&typeof data.result==='object'&&'commit'in data.result)setCommit(String(data.result.commit));}
  return <section className="space-y-2 rounded border p-3 text-sm">
    <h3 className="font-semibold">Project GitHub App · read-only</h3>
    <button type="button" disabled={busy} onClick={()=>void run(load)}>Load repository connection</button>
    {error?<p role="alert" className="text-destructive">{error}</p>:null}
    {canManage?<><details><summary>Configure a repository-scoped GitHub App</summary><p>Use a customer-owned App installed on the selected repository with Contents and Checks read permissions. The private key is encrypted and never shown again.</p>
      {(['appId','installationId','repositoryId','owner','repository'] as const).map(key=><label key={key} className="block">{key}<input className="w-full rounded border bg-background p-2" value={config[key]} onChange={e=>setConfig({...config,[key]:e.target.value})}/></label>)}
      <label className="block">App private key<textarea className="w-full rounded border bg-background p-2" value={config.privateKey} autoComplete="off" onChange={e=>setConfig({...config,privateKey:e.target.value})}/></label>
      <button type="button" disabled={busy} onClick={()=>void run(async()=>{await action('configure',config);setConfig({...config,privateKey:''});setResult(null);await load();})}>Verify and save scoped connection</button>
    </details>{connection?<><p>{connection.owner}/{connection.repository}</p><button type="button" disabled={busy} onClick={()=>void run(async()=>{await action('disable');setResult(null);await load();})}>Disconnect</button>
      <label className="block">Commit SHA (blank for default branch tree)<input className="w-full rounded border bg-background p-2" value={commit} onChange={e=>setCommit(e.target.value)}/></label>
      <label className="block">File path<input className="w-full rounded border bg-background p-2" value={path} onChange={e=>setPath(e.target.value)}/></label>
      <label className="block">Base commit SHA for diff<input className="w-full rounded border bg-background p-2" value={base} onChange={e=>setBase(e.target.value)}/></label>
      <div className="flex flex-wrap gap-3">{['tree','file','compare','checks'].map(name=><button key={name} type="button" disabled={busy} className="rounded border px-2 py-1" onClick={()=>void run(()=>read(name))}>{name}</button>)}</div>
      {result?<pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words">{JSON.stringify(result,null,2)}</pre>:null}
      {result&&typeof result==='object'&&'name'in result&&'content'in result&&typeof result.name==='string'&&typeof result.content==='string'?<button type="button" disabled={busy} onClick={()=>onSource({name:String(result.name),content:String(result.content)})}>Attach reviewed file to chat</button>:null}
    </>:null}</>:null}
  </section>;
}

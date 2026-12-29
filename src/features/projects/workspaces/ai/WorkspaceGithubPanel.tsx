'use client';

import { useState } from 'react';

type Connection={id:string;owner:string;repository:string;repositoryId:string};
export function WorkspaceGithubPanel({endpoint,onSource}:{endpoint:string;onSource:(source:{name:string;content:string})=>void}){
  const [connection,setConnection]=useState<Connection|null>(null);
  const [canManage,setCanManage]=useState(false);
  const [writesEnabled,setWritesEnabled]=useState(false);
  const [patch,setPatch]=useState('');
  const [title,setTitle]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const [pull,setPull]=useState(true);
  const [writeKey,setWriteKey]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [config,setConfig]=useState({appId:'',installationId:'',repositoryId:'',owner:'',repository:'',privateKey:''});
  const [commit,setCommit]=useState('');
  const [base,setBase]=useState('');
  const [path,setPath]=useState('');
  const [result,setResult]=useState<unknown>(null);
  async function run(work:()=>Promise<void>){if(busy)return;setBusy(true);setError('');try{await work();}catch{setError('GitHub operation unavailable. Verify the project App installation and permissions.');}finally{setBusy(false);}}
  async function load(){const response=await fetch(endpoint,{cache:'no-store'});if(!response.ok)throw new Error();const data=await response.json() as {connection:Connection|null;canManage:boolean;writesEnabled:boolean};setWritesEnabled(data.writesEnabled);setConnection(data.connection);setCanManage(data.canManage);}
  async function action(operation:string,input?:unknown){const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation,input})});if(!response.ok)throw new Error();return response.json() as Promise<{result?:unknown}>;}
  async function read(actionName:string){const input=actionName==='tree'?{action:actionName,...(commit?{commit}:{})}:actionName==='compare'?{action:actionName,base,head:commit}:actionName==='file'?{action:actionName,commit,path}:{action:actionName,commit};const data=await action('read',input);setResult(data.result);if(actionName==='tree'&&data.result&&typeof data.result==='object'&&'commit'in data.result){setCommit(String(data.result.commit));setConfirmed(false);setWriteKey('');}}
  return <section className="space-y-2 rounded border p-3 text-sm">
    <h3 className="font-semibold">Project GitHub App</h3>
    <button type="button" disabled={busy} onClick={()=>void run(load)}>Load repository connection</button>
    {error?<p role="alert" className="text-destructive">{error}</p>:null}
    {canManage?<><details><summary>Configure a repository-scoped GitHub App</summary><p>Use a customer-owned App installed on the selected repository with Contents and Checks read permissions. The private key is encrypted and never shown again.</p>
      {(['appId','installationId','repositoryId','owner','repository'] as const).map(key=><label key={key} className="block">{key}<input className="w-full rounded border bg-background p-2" value={config[key]} onChange={e=>setConfig({...config,[key]:e.target.value})}/></label>)}
      <label className="block">App private key<textarea className="w-full rounded border bg-background p-2" value={config.privateKey} autoComplete="off" onChange={e=>setConfig({...config,privateKey:e.target.value})}/></label>
      <button type="button" disabled={busy} onClick={()=>void run(async()=>{await action('configure',config);setConfig({...config,privateKey:''});setResult(null);await load();})}>Verify and save scoped connection</button>
    </details>{connection?<><p>{connection.owner}/{connection.repository}</p><button type="button" disabled={busy} onClick={()=>void run(async()=>{await action('disable');setResult(null);await load();})}>Disconnect</button>
      <label className="block">Commit SHA (blank for default branch tree)<input className="w-full rounded border bg-background p-2" value={commit} onChange={e=>{setCommit(e.target.value);setConfirmed(false);setWriteKey('');}}/></label>
      <label className="block">File path<input className="w-full rounded border bg-background p-2" value={path} onChange={e=>setPath(e.target.value)}/></label>
      <label className="block">Base commit SHA for diff<input className="w-full rounded border bg-background p-2" value={base} onChange={e=>setBase(e.target.value)}/></label>
      <div className="flex flex-wrap gap-3">{['tree','file','compare','checks'].map(name=><button key={name} type="button" disabled={busy} className="rounded border px-2 py-1" onClick={()=>void run(()=>read(name))}>{name}</button>)}</div>
      {writesEnabled?<details className="space-y-2"><summary>Review and publish a new branch</summary>
        <p>Requires a selected App with Contents and Pull requests write permission. No default branch update or merge. A new branch or draft PR may trigger existing repository CI. Review exact file contents and expected base blob IDs.</p>
        <label className="block">Commit title<input className="w-full rounded border bg-background p-2" value={title} maxLength={100} onChange={e=>{setTitle(e.target.value);setConfirmed(false);setWriteKey('');}}/></label>
        <label className="block">Changes JSON (array of path, expectedBlob SHA or null for new file, content)<textarea className="w-full rounded border bg-background p-2 font-mono" rows={8} maxLength={48000} value={patch} onChange={e=>{setPatch(e.target.value);setConfirmed(false);setWriteKey('');}}/></label>
        <label className="block"><input type="checkbox" checked={pull} onChange={e=>{setPull(e.target.checked);setConfirmed(false);setWriteKey('');}}/> Open draft pull request</label>
        <label className="block"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I authorize this exact patch against the commit above and understand external CI may run.</label>
        <button type="button" disabled={busy||!confirmed||!commit||!title||!patch} onClick={()=>void run(async()=>{
          const key=writeKey||crypto.randomUUID();setWriteKey(key);
          const data=await action('publish',{operationKey:key,connectionId:connection.id,base:commit,title,changes:JSON.parse(patch),createPullRequest:pull,confirmed:true});
          setResult(data.result);setConfirmed(false);
        })}>Publish approved branch</button>
        <p className="text-xs">If the result is unknown, inspect the recorded branch and GitHub before authorizing a different operation. Replaying the same key never dispatches again.</p>
      </details>:null}
      {result?<pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words">{JSON.stringify(result,null,2)}</pre>:null}
      {result&&typeof result==='object'&&'name'in result&&'content'in result&&typeof result.name==='string'&&typeof result.content==='string'?<button type="button" disabled={busy} onClick={()=>onSource({name:String(result.name),content:String(result.content)})}>Attach reviewed file to chat</button>:null}
    </>:null}</>:null}
  </section>;
}

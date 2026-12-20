/** @jest-environment node */
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { aiProviderConnections, projects } from '@/shared/db/schema';
import { encryptConnectionSecret } from '@/shared/security/connection-secrets';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createWorkspaceGithub } from './workspace-github';

it('claims a reviewed branch exactly once, preserves uncertain outcomes, and rejects foreign project scope',async()=>{
  const fixture=await enterprisePostgres([aiProviderConnections,projects]);
  const previous=process.env.MKETY_CONNECTION_SECRET_ENCRYPTION_KEY;
  process.env.MKETY_CONNECTION_SECRET_ENCRYPTION_KEY='fixture-only-connection-secret-at-least-32';
  try{
    const {database,client}=fixture;
    // Focused fixture helper creates unique indexes; add the exact FK target.
    await client.exec('ALTER TABLE saas_template.projects ADD UNIQUE (tenant_id,id)');
    await client.exec(readFileSync('src/shared/db/migrations/0073_workspace_github_writes.sql','utf8'));
    const tenantId=crypto.randomUUID();
    const [project]=await database.insert(projects).values({tenantId,name:'Fixture',slug:'fixture'}).returning();
    const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
    const [connection]=await database.insert(aiProviderConnections).values({tenantId,projectId:project.id,providerKey:'github',mode:'workspace-github-app',status:'active',
      metadata:{appId:'1',installationId:'2',repositoryId:'3',owner:'fixture',repository:'repo'},secretRef:await encryptConnectionSecret({privateKey})}).returning();
    const base='a'.repeat(40),tree='b'.repeat(40),blob='c'.repeat(40),nextTree='d'.repeat(40),commit='e'.repeat(40);
    const writes:string[]=[];
    let interrupt=false;
    const fetcher=jest.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=new URL(String(input));expect(url.origin).toBe('https://api.github.com');expect(init?.redirect).toBe('error');
      const path=url.pathname;
      const data=(value:unknown)=>Response.json(value);
      if(path==='/app/installations/2/access_tokens'){
        expect(JSON.parse(String(init?.body))).toMatchObject({repository_ids:[3]});
        return data({token:'fixture-installation-token'});
      }
      if(path==='/repos/fixture/repo')return data({id:3,full_name:'fixture/repo',default_branch:'main',archived:false});
      if(init?.method==='POST'){
        writes.push(path);
        if(path.endsWith('/git/trees'))return data({sha:nextTree});
        if(path.endsWith('/git/commits'))return data({sha:commit});
        if(path.endsWith('/git/refs')){
          expect(JSON.parse(String(init.body))).toMatchObject({ref:expect.stringMatching(/^refs\/heads\/mkety-workspace\//),sha:commit});
          if(interrupt)throw new Error('Connection lost');
          return data({ref:'created'});
        }
        if(path.endsWith('/pulls'))return data({html_url:'https://github.com/fixture/repo/pull/1',number:1});
      }
      if(path.endsWith('/commits/main'))return data({sha:base});
      if(path.endsWith('/git/commits/'+base))return data({tree:{sha:tree}});
      if(path.endsWith('/git/trees/'+tree))return data({truncated:false,tree:[{path:'src',type:'tree',mode:'040000',sha:tree},{path:'src/a.ts',type:'blob',mode:'100644',sha:blob}]});
      throw new Error('Unexpected fixture call');
    });
    const scope={tenantId,projectId:project.id};
    const store=createWorkspaceGithub(database,scope,fetcher);
    const authorize=async()=>{};
    const signal=new AbortController().signal;
    const input={operationKey:crypto.randomUUID(),connectionId:connection.id,base,title:'Review',createPullRequest:true,confirmed:true,changes:[{path:'src/a.ts',expectedBlob:blob,content:'export const a=1;'}]};
    const first=await store.publish(input,'manager',signal,authorize);
    expect(first).toMatchObject({status:'completed',commit,pullUrl:'https://github.com/fixture/repo/pull/1'});
    const calls=fetcher.mock.calls.length;
    expect(await store.publish(input,'manager',signal,authorize)).toEqual(first);
    expect(fetcher).toHaveBeenCalledTimes(calls);
    await expect(store.publish({...input,title:'Changed'},'manager',signal,authorize)).rejects.toThrow('conflict');
    await expect(createWorkspaceGithub(database,{...scope,projectId:crypto.randomUUID()},fetcher).publish(input,'manager',signal,authorize)).rejects.toThrow('unavailable');
    interrupt=true;
    const second={...input,operationKey:crypto.randomUUID()};
    expect(await store.publish(second,'manager',signal,authorize)).toMatchObject({status:'unknown'});
    const after=fetcher.mock.calls.length;
    expect(await store.publish(second,'manager',signal,authorize)).toMatchObject({status:'unknown'});
    expect(fetcher).toHaveBeenCalledTimes(after);
    expect(writes.filter(path=>path.endsWith('/pulls'))).toHaveLength(1);
  }finally{
    if(previous===undefined)delete process.env.MKETY_CONNECTION_SECRET_ENCRYPTION_KEY;
    else process.env.MKETY_CONNECTION_SECRET_ENCRYPTION_KEY=previous;
    await fixture.client.close();
  }
});

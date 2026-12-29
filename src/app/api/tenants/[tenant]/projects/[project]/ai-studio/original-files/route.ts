import { z } from 'zod';
import { createHash } from 'node:crypto';

import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { requireProjectAccess } from '@/features/projects/server/access';
import { extractWorkspaceDocument, MAX_WORKSPACE_DOCUMENT_BYTES } from '@/features/projects/server/workspace-document';
import { createWorkspaceOriginalFiles, MAX_WORKSPACE_ORIGINAL_BYTES } from '@/features/projects/server/workspace-original-files';
import { createWorkspaceOriginalStorage } from '@/features/projects/server/workspace-original-storage';
import { extractWorkspacePdf } from '@/features/projects/server/workspace-pdf';
import { claimWorkspaceResearch } from '@/features/projects/server/workspace-research-quota';
import { withRequestDatabase } from '@/shared/db/request';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { env } from '@/shared/lib/env';

export const maxDuration=30;
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const unavailable=()=>Response.json({error:'Original file unavailable or allowance reached.'},{status:422,headers});
const enabled=()=>env.ENABLE_AI_FEATURES&&process.env.MKETY_WORKSPACE_ORIGINAL_FILES_ENABLED==='true';
type Context={params:Promise<{tenant:string;project:string}>};
async function scope(context:Context){
  const {tenant:tenantSlug,project:projectSlug}=await context.params;
  const access=await requireProjectAccess({tenantSlug,projectSlug});
  if(access.status!=='ok'||!await hasEntitlement({tenantId:access.tenant.id,entitlement:'workspace.ai',now:new Date()}))throw new Error('Unavailable.');
  return {tenantId:access.tenant.id,projectId:access.project.id,userId:access.session.user.id};
}
export async function GET(request:Request,context:Context){
  if(!enabled())return new Response(null,{status:404,headers});
  try{return await withRequestDatabase(async database=>{
    const owner=await scope(context),library=createWorkspaceOriginalFiles(database,owner);
    const params=new URL(request.url).searchParams;
    const id=params.get('id');
    if(!id)return Response.json(await library.list(z.coerce.number().int().min(0).max(1000).parse(params.get('offset')??0)),{headers});
    const row=await library.find(id);
    if(!row?.readyAt)return unavailable();
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(24000)]);
    const storage=createWorkspaceOriginalStorage(database).content;
    const artifact=await storage.resolve({product:'ai-workspace',tenantId:owner.tenantId,projectId:owner.projectId},id,signal);
    const bytes=await storage.read(artifact,MAX_WORKSPACE_ORIGINAL_BYTES,signal);
    if(!enabled()||JSON.stringify(await scope(context))!==JSON.stringify(owner)||!await library.find(id))return unavailable();
    return new Response(bytes,{headers:{...headers,'Content-Type':'application/octet-stream','Content-Length':String(bytes.byteLength),
      'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(row.name).replace(/['()*]/g,char=>'%'+char.charCodeAt(0).toString(16).toUpperCase())}});
  });}catch{return unavailable();}
}
export async function POST(request:Request,context:Context){
  if(!enabled())return new Response(null,{status:404,headers});
  if(request.headers.get('sec-fetch-site')==='cross-site')return unavailable();
  try{return await withRequestDatabase(async database=>{
    const owner=await scope(context),library=createWorkspaceOriginalFiles(database,owner);
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(24000)]);
    const authorize=async()=>{signal.throwIfAborted();if(!enabled()||JSON.stringify(await scope(context))!==JSON.stringify(owner))throw new Error('Unavailable.');};
    const extractId=new URL(request.url).searchParams.get('extract');
    if(extractId){
      if(process.env.MKETY_WORKSPACE_RESEARCH_ENABLED!=='true')return unavailable();
      const row=await library.find(extractId);
      if(!row?.readyAt||row.byteLength>MAX_WORKSPACE_DOCUMENT_BYTES)return unavailable();
      if(!await claimWorkspaceResearch(database,owner.tenantId,row.byteLength))return Response.json({error:'Daily research allowance reached.'},{status:429,headers});
      const storage=createWorkspaceOriginalStorage(database).content;
      const artifact=await storage.resolve({product:'ai-workspace',tenantId:owner.tenantId,projectId:owner.projectId},extractId,signal);
      const bytes=await storage.read(artifact,MAX_WORKSPACE_DOCUMENT_BYTES,signal);
      await authorize();
      const source=/\.pdf$/i.test(row.name)?await extractWorkspacePdf(row.name,bytes,signal):await extractWorkspaceDocument(row.name,bytes,signal);
      await authorize();
      if(!await library.find(extractId))return unavailable();
      return Response.json({source},{headers});
    }
    if(!request.body||request.headers.get('content-type')!=='application/octet-stream')return unavailable();
    const bytes=await readPrivateObject(request.body,undefined,MAX_WORKSPACE_ORIGINAL_BYTES,signal);
    const target=await library.reserve({name:decodeURIComponent(request.headers.get('x-workspace-filename')??''),operationKey:request.headers.get('x-workspace-upload-key'),
      byteLength:bytes.byteLength,sha256:createHash('sha256').update(new Uint8Array(bytes)).digest('hex')},signal);
    await authorize();
    const storage=createWorkspaceOriginalStorage(database);
    await storage.prepare(signal);
    await authorize();
    if(!await library.find(target.id))return unavailable();
    const id=await storage.content.store({...target.scope,idempotencyKey:target.key},{bytes:new Uint8Array(bytes),mimeType:'application/octet-stream'},signal);
    if(id!==target.id)throw new Error('Original revision mismatch.');
    await authorize();
    if(!await library.find(id))return unavailable();
    return Response.json({id},{status:201,headers});
  });}catch{return unavailable();}
}
export async function DELETE(request:Request,context:Context){
  if(!enabled()||request.headers.get('sec-fetch-site')==='cross-site')return unavailable();
  try{return await withRequestDatabase(async database=>{
    const library=createWorkspaceOriginalFiles(database,await scope(context));
    const id=z.uuid().parse(new URL(request.url).searchParams.get('id'));
    return await library.hide(id)?Response.json({hidden:true},{headers}):unavailable();
  });}catch{return unavailable();}
}

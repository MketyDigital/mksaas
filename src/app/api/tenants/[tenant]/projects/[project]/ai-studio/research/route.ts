import { z } from 'zod';

import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { requireProjectAccess } from '@/features/projects/server/access';
import { extractWorkspaceDocument, MAX_WORKSPACE_DOCUMENT_BYTES } from '@/features/projects/server/workspace-document';
import { extractWorkspacePdf } from '@/features/projects/server/workspace-pdf';
import { createWorkspaceResearchLibrary } from '@/features/projects/server/workspace-research-library';
import { claimWorkspaceResearch } from '@/features/projects/server/workspace-research-quota';
import { retrieveWorkspaceReference } from '@/features/projects/server/workspace-research';
import { withRequestDatabase } from '@/shared/db/request';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { env } from '@/shared/lib/env';

export const maxDuration = 30;
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const unavailable = () => Response.json({ error: 'Reference unavailable, unsupported format, or extraction limit exceeded.' }, { status: 422, headers });
type Context = { params: Promise<{ tenant: string; project: string }> };
const libraryEnabled=()=>env.ENABLE_AI_FEATURES && process.env.MKETY_WORKSPACE_RESEARCH_ENABLED==='true' && process.env.MKETY_WORKSPACE_RESEARCH_LIBRARY_ENABLED==='true';
async function libraryScope(context:Context){
  const {tenant:tenantSlug,project:projectSlug}=await context.params;
  const access=await requireProjectAccess({tenantSlug,projectSlug});
  if(access.status!=='ok'||!await hasEntitlement({tenantId:access.tenant.id,entitlement:'workspace.ai'}))throw new Error('Reference unavailable.');
  return {tenantId:access.tenant.id,projectId:access.project.id,userId:access.session.user.id};
}
export async function GET(request:Request,context:Context){
  if(!libraryEnabled())return new Response(null,{status:404,headers});
  try{return await withRequestDatabase(async database=>{
    const scope=await libraryScope(context);
    const library=createWorkspaceResearchLibrary(database,scope);
    const params=new URL(request.url).searchParams;
    const id=params.get('id');
    const result=id?{source:await library.read(id)}:await library.list(z.coerce.number().int().min(0).max(1000).parse(params.get('offset')??0));
    if(id&&'source'in result&&!result.source)return unavailable();
    if(JSON.stringify(await libraryScope(context))!==JSON.stringify(scope))return unavailable();
    return Response.json(result,{headers});
  });}catch{return unavailable();}
}
export async function DELETE(request:Request,context:Context){
  if(!libraryEnabled())return new Response(null,{status:404,headers});
  if(request.headers.get('sec-fetch-site')==='cross-site')return unavailable();
  try{return await withRequestDatabase(async database=>{
    const scope=await libraryScope(context);
    const id=z.uuid().parse(new URL(request.url).searchParams.get('id'));
    const removed=await createWorkspaceResearchLibrary(database,scope).remove(id);
    return removed?Response.json({removed:true},{headers}):unavailable();
  });}catch{return unavailable();}
}
export async function POST(request: Request, context: Context) {
  if (!env.ENABLE_AI_FEATURES || process.env.MKETY_WORKSPACE_RESEARCH_ENABLED !== 'true') return new Response(null, { status: 404, headers });
  if (request.headers.get('sec-fetch-site') === 'cross-site' || !request.body) return unavailable();
  const body = request.body;
  const kind = request.headers.get('x-workspace-reference-kind');
  if (kind !== 'document' && kind !== 'url') return unavailable();
  try {
    return await withRequestDatabase(async (database) => {
      const { tenant: tenantSlug, project: projectSlug } = await context.params;
      const access = await requireProjectAccess({ tenantSlug, projectSlug });
      if (access.status !== 'ok' || !await hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.ai' })) return unavailable();
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
      const bytes = await readPrivateObject(body, undefined, kind === 'url' ? 2000 : MAX_WORKSPACE_DOCUMENT_BYTES, signal);
      if (!await claimWorkspaceResearch(database, access.tenant.id, kind === 'url' ? 256000 : bytes.byteLength)) {
        return Response.json({ error: 'Daily research allowance reached.' }, { status: 429, headers });
      }
      signal.throwIfAborted();
      const name = kind === 'document' ? decodeURIComponent(request.headers.get('x-workspace-filename') ?? '') : '';
      const source = kind === 'url'
        ? await retrieveWorkspaceReference(z.string().url().max(1800).parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), signal)
        : /\.pdf$/i.test(name) ? await extractWorkspacePdf(name,bytes,signal) : await extractWorkspaceDocument(name, bytes, signal);
      const current = await requireProjectAccess({ tenantSlug, projectSlug });
      if (current.status !== 'ok' || current.tenant.id !== access.tenant.id || current.project.id !== access.project.id ||
          current.session.user.id !== access.session.user.id || !await hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.ai' })) return unavailable();
      if(request.headers.get('x-workspace-save-reference')==='true' && libraryEnabled()){
        const saved=await createWorkspaceResearchLibrary(database,{tenantId:access.tenant.id,projectId:access.project.id,userId:access.session.user.id})
          .save({name:source.name,content:source.content,...('url'in source?{sourceUrl:source.url}:{})});
        return Response.json({source,savedId:saved?.id??null},{headers});
      }
      return Response.json({ source }, { headers });
    });
  } catch { return unavailable(); }
}

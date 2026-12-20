import { z } from 'zod';

import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { requireProjectAccess } from '@/features/projects/server/access';
import { createWorkspaceGithub } from '@/features/projects/server/workspace-github';
import { withRequestDatabase } from '@/shared/db/request';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { env } from '@/shared/lib/env';

export const maxDuration = 30;
const headers = { 'Cache-Control': 'private, no-store' };
type Context = { params: Promise<{ tenant: string; project: string }> };
const unavailable = () => Response.json({ error: 'Scoped GitHub App unavailable.' }, { status: 422, headers });
function enabled() { return env.ENABLE_AI_FEATURES && process.env.MKETY_WORKSPACE_GITHUB_APP_ENABLED === 'true'; }
async function access(context: Context) {
  const { tenant: tenantSlug, project: projectSlug } = await context.params;
  const result = await requireProjectAccess({ tenantSlug, projectSlug });
  return result.status === 'ok' && await hasEntitlement({tenantId:result.tenant.id,entitlement:'workspace.ai'}) ? result : null;
}
export async function GET(_request: Request, context: Context) {
  if (!enabled()) return new Response(null,{status:404,headers});
  return withRequestDatabase(async database => {
    const actor = await access(context);
    if (!actor?.canManage) return unavailable();
    const store = createWorkspaceGithub(database,{tenantId:actor.tenant.id,projectId:actor.project.id});
    return Response.json({ connection:await store.configuration(), canManage:actor.canManage, writesEnabled:process.env.MKETY_WORKSPACE_GITHUB_WRITES_ENABLED==='true' },{headers});
  });
}
export async function POST(request: Request, context: Context) {
  if (!enabled()) return new Response(null,{status:404,headers});
  if (request.headers.get('sec-fetch-site') === 'cross-site' || !request.body || request.headers.get('content-type')?.split(';')[0] !== 'application/json') return unavailable();
  const body=request.body;
  try {
    return await withRequestDatabase(async database=>{
      const actor=await access(context);
      if(!actor?.canManage)return unavailable();
      const scope={tenantId:actor.tenant.id,projectId:actor.project.id};
      const store=createWorkspaceGithub(database,scope);
      const signal=AbortSignal.any([request.signal,AbortSignal.timeout(20000)]);
      const command=z.strictObject({operation:z.enum(['configure','disable','read','publish']),input:z.unknown().optional()}).parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await readPrivateObject(body,undefined,64000,signal))));
      const authorize=async()=>{
        signal.throwIfAborted();
        const current=await access(context);
        if(!enabled() || !current || current.tenant.id!==scope.tenantId || current.project.id!==scope.projectId || current.session.user.id!==actor.session.user.id ||
          !current.canManage) throw new Error('GitHub authorization unavailable.');
      };
      await authorize();
      if(command.operation==='configure'){await store.configure(command.input,actor.session.user.id,signal,authorize);return Response.json({ok:true},{headers});}
      if(command.operation==='disable'){await store.disable();return Response.json({ok:true},{headers});}
      if(command.operation==='publish'){
        if(process.env.MKETY_WORKSPACE_GITHUB_WRITES_ENABLED!=='true')return unavailable();
        return Response.json({result:await store.publish(command.input,actor.session.user.id,signal,authorize)},{headers});
      }
      // Private repositories are manager-only in this initial app integration.
      if(!actor.canManage)return unavailable();
      return Response.json({result:await store.read(command.input,signal,async()=>{await authorize();const current=await access(context);if(!current?.canManage)throw new Error('Manager access required.');})},{headers});
    });
  }catch{return unavailable();}
}

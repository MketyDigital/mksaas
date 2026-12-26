import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { createStudioVideoRequests } from '@/features/ai-runtime/server/studio-video-requests';
import { studioCookie, studioOrigin } from '@/features/product-contracts/server/studio-identity';
import { withRequestDatabase } from '@/shared/db/request';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { getSessionByToken } from '@/shared/lib/auth/repository';

const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'};
const unavailable=()=>Response.json({error:'Video request unavailable.'},{status:422,headers});
const enabled=(request:NextRequest)=>request.nextUrl.origin===studioOrigin&&process.env.MKETY_STUDIO_AUTH_ENABLED==='true'&&process.env.MKETY_STUDIO_PORTAL_ENABLED==='true'&&process.env.MKETY_STUDIO_VIDEO_REQUESTS_ENABLED==='true';
export async function GET(request:NextRequest){
  if(!enabled(request))return new Response(null,{status:404,headers});
  const token=request.cookies.get(studioCookie)?.value;
  if(!token)return unavailable();
  try{return await withRequestDatabase(async database=>{
    const session=await getSessionByToken(token,database,'studio');
    if(!session)return unavailable();
    const contractId=z.uuid().parse(request.nextUrl.searchParams.get('contractId'));
    const service=createStudioVideoRequests(database);
    if(request.nextUrl.searchParams.get('estimate')==='true'){
      const estimate=await service.estimate({contractId,projectId:request.nextUrl.searchParams.get('projectId'),
        mode:request.nextUrl.searchParams.get('mode'),...(request.nextUrl.searchParams.has('resolution')?{resolution:request.nextUrl.searchParams.get('resolution')} : {}),durationMs:z.coerce.number().int().parse(request.nextUrl.searchParams.get('durationMs'))},session.user.id);
      return Response.json({estimate},{headers});
    }
    return Response.json({requests:await service.list(contractId,session.user.id)},{headers});
  });}catch{return unavailable();}
}
export async function POST(request:NextRequest){
  if(!enabled(request)||request.headers.get('origin')!==studioOrigin||request.headers.get('content-type')?.split(';')[0]!=='application/json'||!request.body)return unavailable();
  const token=request.cookies.get(studioCookie)?.value;
  if(!token)return unavailable();
  try{
    const bytes=await readPrivateObject(request.body,undefined,24000,AbortSignal.any([request.signal,AbortSignal.timeout(10000)]));
    const raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    return await withRequestDatabase(async database=>{
      const session=await getSessionByToken(token,database,'studio');
      if(!session)return unavailable();
      return Response.json({request:await createStudioVideoRequests(database).submit(raw,session.user.id)},{status:201,headers});
    });
  }catch{return unavailable();}
}

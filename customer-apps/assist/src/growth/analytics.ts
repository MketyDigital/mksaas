import { analyticsUsage } from "./analytics-commercial.ts";
/** Analytics foundation. No dependence on platform DB, no inference or routine logs. */
type Session={customerId:string;userId:string;role:"owner"|"admin"|"member"};
type Background={waitUntil(promise:Promise<unknown>):void};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const now=()=>Math.floor(Date.now()/1000);
const opaque=/^[a-f0-9]{32}$/;
const uid=()=>crypto.randomUUID().replaceAll("-","");
const baseHeaders={"cache-control":"no-store","referrer-policy":"no-referrer"};
const invite=/^https:\/\/t\.me\/(?:\+|joinchat\/)[A-Za-z0-9_-]{5,128}$/;
const bot=/^[A-Za-z0-9_]{5,32}$/;
export function analyticsNativeTarget(row:any):string|null{
 if(row.acquisition_mode==="channel_first")return invite.test(String(row.general_invite_url??""))?String(row.general_invite_url):null;
 if(row.acquisition_mode==="bot_first"&&bot.test(String(row.verified_bot_username??""))&&/^[A-Za-z0-9_-]{1,48}$/.test(String(row.campaign_id??"")))
  return "https://t.me/"+row.verified_bot_username+"?start=gc_"+row.campaign_id;
 return null;
}
const fields=`g.id AS campaign_id,g.acquisition_mode,g.general_invite_url,s.verified_bot_username,s.verified_at,g.status AS campaign_status,
 l.id AS link_id,l.capture_enabled,fp.growth_analytics_paused AS collection_paused,
 CASE WHEN fp.growth_analytics_enabled=1 AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1 AND c.status='active' AND p.enabled=1 THEN 1 ELSE 0 END AS entitled`;
const joins=`FROM growth_campaigns g JOIN customers c ON c.id=g.customer_id
 JOIN feature_policy fp ON fp.customer_id=g.customer_id
 LEFT JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id
 LEFT JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id
 LEFT JOIN growth_analytics_links l ON l.customer_id=g.customer_id AND l.assistant_id=g.assistant_id AND l.campaign_id=g.id`;

export async function handleAnalyticsOperatorApi(request:Request,db:D1Database,operatorId:string):Promise<Response|null>{
 if(new URL(request.url).pathname!=="/api/ops/growth-analytics-entitlement")return null;
 if(request.method!=="PATCH")return json({error:"method_not_allowed"},405);
 const body=await request.json<any>().catch(()=>null);
 if(typeof body?.customerId!=="string"||!body.customerId||body.customerId.length>160||typeof body.enabled!=="boolean")return json({error:"invalid_growth_analytics_entitlement"},400);
 const existing=await db.prepare("SELECT growth_analytics_enabled FROM feature_policy WHERE customer_id=?").bind(body.customerId).first<any>();
 if(!existing)return json({error:"customer_not_found"},404);
 const enabled=body.enabled?1:0,at=now();
 if(Number(existing.growth_analytics_enabled)===enabled)return json({ok:true});
 await db.batch([
  db.prepare("UPDATE feature_policy SET growth_analytics_enabled=?,updated_at=? WHERE customer_id=? AND growth_analytics_enabled<>?").bind(enabled,at,body.customerId,enabled),
  db.prepare(`INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at)
   SELECT ?,'operator',?,?,'growth.analytics.entitlement.updated','customer',?,?,? WHERE changes()>0`).bind(uid(),operatorId,body.customerId,body.customerId,JSON.stringify({enabled:body.enabled}),at)
 ]);
 return json({ok:true});
}

/** Owner/admin read; owner only changes capture. Scoped in the database, not the body. */
export async function handleGrowthAnalyticsApi(request:Request,db:D1Database,session:Session,publicHost:string):Promise<Response|null>{
 const url=new URL(request.url),m=/^\/api\/growth\/campaigns\/([A-Za-z0-9_-]{1,160})\/analytics$/.exec(url.pathname);
 if(!m)return null;
 if(!["owner","admin"].includes(session.role))return json({error:"forbidden"},403);
 const row=await db.prepare("SELECT "+fields+",g.assistant_id "+joins+" WHERE g.customer_id=? AND g.id=?").bind(session.customerId,m[1]).first<any>();
 if(!row)return json({error:"campaign_not_found"},404);
 if(Number(row.entitled)!==1)return json({error:"growth_analytics_not_entitled"},403);
 const native=analyticsNativeTarget(row);
 if(request.method==="PATCH"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  const body=await request.json<any>().catch(()=>null);
  if(typeof body?.enabled!=="boolean")return json({error:"invalid_growth_analytics_setting"},400);
  if(body.enabled&&(!native||!row.verified_at))return json({error:"growth_analytics_target_unverified"},409);
  if(!body.enabled&&!row.link_id)return json({ok:true,enabled:false});
  if(row.link_id&&Number(row.capture_enabled)===(body.enabled?1:0))return json({ok:true,enabled:body.enabled});
  const at=now(),id=row.link_id||uid(),enabled=body.enabled?1:0;
  const result=await db.batch([
   db.prepare(`INSERT INTO growth_analytics_links(id,customer_id,assistant_id,campaign_id,capture_enabled,created_at,updated_at)
    SELECT ?,g.customer_id,g.assistant_id,g.id,?,?,? FROM growth_campaigns g
    JOIN customers c ON c.id=g.customer_id AND c.status='active'
    JOIN feature_policy fp ON fp.customer_id=g.customer_id AND fp.growth_analytics_enabled=1 AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
    JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
    JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id
    WHERE g.customer_id=? AND g.assistant_id=? AND g.id=? AND (?=0 OR s.verified_at IS NOT NULL)
    ON CONFLICT(customer_id,assistant_id,campaign_id) DO UPDATE SET capture_enabled=excluded.capture_enabled,updated_at=excluded.updated_at
    WHERE growth_analytics_links.capture_enabled<>excluded.capture_enabled`).bind(id,enabled,at,at,session.customerId,row.assistant_id,row.campaign_id,enabled),
   db.prepare(`INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at)
    SELECT ?,'user',?,?,'growth.analytics.capture.updated','campaign',?,?,? WHERE changes()>0`).bind(uid(),session.userId,session.customerId,row.campaign_id,JSON.stringify({enabled:body.enabled}),at)
  ]);
  if(!Number(result[0]?.meta.changes||0))return json({error:"growth_analytics_configuration_changed"},409);
  return json({ok:true,enabled:body.enabled});
 }
 if(request.method!=="GET")return json({error:"method_not_allowed"},405);
 // Indexed daily aggregates; never scan the contact roster or raw events for this report.
 const scope=[session.customerId,row.assistant_id,row.campaign_id];
 const days=Number(url.searchParams.get("days")??30);
 if(![1,7,30,90,365].includes(days))return json({error:"invalid_analytics_range"},400);
 const lastDay=Math.floor(now()/86400),firstDay=lastDay-days+1;
 const daily=await db.prepare("SELECT day,metric,value FROM growth_analytics_daily WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND day BETWEEN ? AND ? ORDER BY day,metric").bind(...scope,firstDay,lastDay).all<any>();
 const totals:Record<string,number>={};for(const item of daily.results??[])totals[item.metric]=(totals[item.metric]??0)+Number(item.value);
 const freshness=await db.prepare("SELECT stream,rolled_up_at FROM growth_analytics_rollup_cursors ORDER BY stream").bind().all<any>();
 const usage=await analyticsUsage(db,session.customerId);
 return json({usage,nativeUrl:native,trackedUrl:row.link_id?"https://"+publicHost+"/t/"+row.link_id:null,
  captureEnabled:Number(row.capture_enabled)===1,daily:daily.results??[],totals,range:{days,firstDay,lastDay,timezone:"UTC"},freshness:freshness.results??[],coverage:"observed_events_only"});
}

/** One indexed lookup; no synchronous analytics write, no queue, no logs.
 * Keep forwarding even after entitlement/capture revoke. No arbitrary target parameter.
 * No cache until a safe invalidation strategy and cost benchmark are available.
 */
export async function handleGrowthAnalyticsRedirect(request:Request,db:D1Database,ctx?:Background):Promise<Response>{
 const url=new URL(request.url),slug=url.pathname.slice(3);
 if(!opaque.test(slug)||url.search)return new Response("Link unavailable",{status:404,headers:baseHeaders});
 if(!["GET","HEAD"].includes(request.method))return new Response("Method not allowed",{status:405,headers:{...baseHeaders,allow:"GET, HEAD"}});
 const row=await db.prepare("SELECT "+fields+" "+joins+" WHERE l.id=?").bind(slug).first<any>();
 const target=row&&analyticsNativeTarget(row);
 if(!target)return new Response("Link unavailable",{status:404,headers:baseHeaders});
 const preview=/prefetch|prerender|preview/i.test((request.headers.get("purpose")||"")+" "+(request.headers.get("sec-purpose")||""))||/facebookexternalhit|telegrambot|twitterbot|slackbot|discordbot|linkedinbot|whatsapp|bingbot|googlebot/i.test(request.headers.get("user-agent")||"");
 if(request.method==="GET"&&!preview&&ctx&&Number(row.collection_paused)===0&&Number(row.entitled)===1&&Number(row.capture_enabled)===1&&row.campaign_status!=="archived"&&row.verified_at){
  // Atomic recheck prevents delayed writes after owner/Operator revocation.
  // Raw requests, not human or unique counts. Best effort, no retries.
  ctx.waitUntil(db.prepare(`INSERT INTO growth_analytics_visits(link_id,occurred_at)
   SELECT l.id,? FROM growth_analytics_links l
   JOIN feature_policy fp ON fp.customer_id=l.customer_id AND fp.growth_analytics_enabled=1 AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1 AND fp.growth_analytics_paused=0
   JOIN customers c ON c.id=l.customer_id AND c.status='active'
   JOIN growth_assistant_policies p ON p.customer_id=l.customer_id AND p.assistant_id=l.assistant_id AND p.enabled=1
   JOIN growth_campaigns g ON g.customer_id=l.customer_id AND g.assistant_id=l.assistant_id AND g.id=l.campaign_id AND g.status<>'archived'
   JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id AND s.verified_at IS NOT NULL
   WHERE l.id=? AND l.capture_enabled=1`).bind(now(),slug).run().catch(()=>undefined));
 }
 return new Response(null,{status:302,headers:{...baseHeaders,location:target}});
}

/** Bound cleanup; existing hourly cron, no additional schedule or per-visit job. */
export async function purgeGrowthAnalyticsVisits(db:D1Database,at=now()):Promise<void>{
 await db.prepare("DELETE FROM growth_analytics_visits WHERE id IN (SELECT id FROM growth_analytics_visits WHERE occurred_at<? AND id<=(SELECT last_id FROM growth_analytics_rollup_cursors WHERE stream='visits') ORDER BY occurred_at LIMIT 5000)").bind(at-30*86400).run();
}

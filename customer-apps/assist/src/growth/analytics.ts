import {admitAnalyticsVisit} from "./analytics-admission.ts";
import {handleAnalyticsInviteReconciliation} from "./analytics-invite-recovery.ts";
import {analyticsDateRange} from "./analytics-range.ts";
import {readAnalyticsHistorical} from "./analytics-backfill.ts";
import {readMembershipSnapshot,refreshMembershipSnapshot} from "./analytics-membership.ts";
import {handleAnalyticsResources,purgeAnalyticsResourceDays} from "./analytics-resources.ts";
import {readAnalyticsCohorts} from "./analytics-cohorts.ts";
import {readAnalyticsContactTimeline,exportAnalyticsSummary,workspaceUncapturedSql} from "./analytics-reports.ts";
import { analyticsUsage,customerAnalyticsUsage } from "./analytics-commercial.ts";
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
export function analyticsLinkTarget(row:any):string|null{
 if(Number(row.is_default)!==0)return analyticsNativeTarget(row);
 if(row.acquisition_mode==="bot_first"&&bot.test(String(row.verified_bot_username??""))&&opaque.test(String(row.link_id??"")))
  return "https://t.me/"+row.verified_bot_username+"?start=gs_"+row.link_id;
 if(row.acquisition_mode==="channel_first"&&row.verified_at&&row.source_invite_bot_id===row.verified_bot_id&&row.source_invite_chat_id===row.general_chat_id&&invite.test(String(row.source_invite_url??"")))
  return String(row.source_invite_url);
 return analyticsNativeTarget(row);
}
const fields=`g.id AS campaign_id,g.acquisition_mode,g.general_invite_url,g.general_chat_id,g.vip_chat_id,s.verified_bot_username,s.verified_bot_id,s.verified_at,g.status AS campaign_status,
 l.id AS link_id,l.capture_enabled,l.is_default,l.label,l.source_invite_url,l.source_invite_bot_id,l.source_invite_chat_id,fp.growth_analytics_source_limit AS source_limit,fp.growth_analytics_resource_limit AS resource_limit,fp.growth_analytics_paused AS collection_paused,fp.growth_analytics_first_enabled_at AS first_enabled_at,
 CASE WHEN fp.growth_analytics_enabled=1 AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1 AND c.status='active' AND p.enabled=1 THEN 1 ELSE 0 END AS entitled`;
const joinsBase=`FROM growth_campaigns g JOIN customers c ON c.id=g.customer_id
 JOIN feature_policy fp ON fp.customer_id=g.customer_id
 LEFT JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id
 LEFT JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id
`;
const linkJoin=` LEFT JOIN growth_analytics_links l ON l.customer_id=g.customer_id AND l.assistant_id=g.assistant_id AND l.campaign_id=g.id`;
const joins=joinsBase+linkJoin+" AND l.is_default=1";

export async function handleAnalyticsOperatorApi(request:Request,db:D1Database,operatorId:string):Promise<Response|null>{
 const reconcile=await handleAnalyticsInviteReconciliation(request,db,operatorId);if(reconcile)return reconcile;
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
type SourceDeps={
 readCounts?:(assistantId:string,botId:string,generalChatId:string,vipChatId:string)=>Promise<{general:number|null;vip:number|null}>;
 createGeneralInvite:(assistantId:string,botId:string,chatId:string,label:string)=>Promise<string|null>;
 revokeGeneralInvite?:(assistantId:string,botId:string,chatId:string,url:string)=>Promise<boolean>;
};
const validLabel=(value:unknown):value is string=>typeof value==="string"&&value.trim().length>0&&value.trim().length<=60&&!/[\x00-\x1f\x7f]/.test(value);
export async function handleGrowthAnalyticsApi(request:Request,db:D1Database,session:Session,publicHost:string,deps?:SourceDeps):Promise<Response|null>{
 const url=new URL(request.url),report=/^\/api\/growth\/campaigns\/([A-Za-z0-9_-]{1,160})\/analytics\/(membership|resources|export|contacts\/([A-Za-z0-9_-]{1,160}))$/.exec(url.pathname);
 const m=/^\/api\/growth\/campaigns\/([A-Za-z0-9_-]{1,160})\/analytics(?:\/(links)(?:\/([a-f0-9]{32})(?:\/(invite))?)?)?$/.exec(url.pathname)??report;
 if(!m)return null;
 if(!["owner","admin"].includes(session.role))return json({error:"forbidden"},403);
 const row=await db.prepare("SELECT "+fields+",g.assistant_id "+joins+" WHERE g.customer_id=? AND g.id=?").bind(session.customerId,m[1]).first<any>();
 if(!row)return json({error:"campaign_not_found"},404);
 if(Number(row.entitled)!==1)return json({error:"growth_analytics_not_entitled"},403);
 const native=analyticsNativeTarget(row);
 if(report){
  const scope:[string,string,string]=[session.customerId,String(row.assistant_id),String(row.campaign_id)];
  if(report[2]==="membership"){
   if(request.method==="GET")return json({snapshot:await readMembershipSnapshot(db,scope,row)});
   if(request.method!=="POST")return json({error:"method_not_allowed"},405);
   if(session.role!=="owner")return json({error:"owner_required"},403);
   return refreshMembershipSnapshot(db,scope,row,deps?.readCounts);
  }
  if(report[2]==="resources")return handleAnalyticsResources(request,db,session,scope,publicHost,Number(row.resource_limit));
  if(request.method!=="GET")return json({error:"method_not_allowed"},405);
  if(report[3])return readAnalyticsContactTimeline(db,scope,report[3],url);
  const range=analyticsDateRange(url);if(!range)return json({error:"invalid_analytics_range"},400);
  return exportAnalyticsSummary(db,scope,range.firstDay,range.lastDay);
 }
 if(m[2]){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  const scope=[session.customerId,row.assistant_id,row.campaign_id];
  if(!m[3]&&request.method==="POST"){
   if(!Number(row.source_limit)||!native||!row.verified_at||row.campaign_status==="archived")return json({error:"analytics_source_links_unavailable"},409);
   const body=await request.json<any>().catch(()=>null);
   if(!validLabel(body?.label))return json({error:"invalid_analytics_link_label"},400);
   const linkId=uid(),at=now(),label=body.label.trim();
   try{
    const out=await db.batch([
     db.prepare(`INSERT INTO growth_analytics_links(id,customer_id,assistant_id,campaign_id,is_default,label,capture_enabled,created_at,updated_at)
      SELECT ?,g.customer_id,g.assistant_id,g.id,0,?,1,?,? FROM growth_campaigns g
      JOIN customers c ON c.id=g.customer_id AND c.status='active'
      JOIN feature_policy f ON f.customer_id=g.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1 AND f.growth_analytics_source_limit>0
      JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
      JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id AND s.verified_at IS NOT NULL
      WHERE g.customer_id=? AND g.assistant_id=? AND g.id=? AND g.status<>'archived'
      AND (SELECT COUNT(*) FROM growth_analytics_links l WHERE l.customer_id=g.customer_id AND l.assistant_id=g.assistant_id AND l.campaign_id=g.id AND l.is_default=0)<f.growth_analytics_source_limit`).bind(linkId,label,at,at,...scope),
     db.prepare(`INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at)
      SELECT ?,'user',?,?,'growth.analytics.link.created','campaign',?,?,? WHERE changes()>0`).bind(uid(),session.userId,session.customerId,row.campaign_id,JSON.stringify({linkId,label}),at)
    ]);
    if(!Number(out[0]?.meta.changes||0))return json({error:"analytics_source_limit_or_configuration"},409);
   }catch(e){if(String(e).includes("UNIQUE"))return json({error:"analytics_link_label_exists"},409);throw e}
   return json({ok:true,linkId,trackedUrl:"https://"+publicHost+"/t/"+linkId},201);
  }
  if(!m[3])return json({error:"method_not_allowed"},405);
  const link=await db.prepare("SELECT * FROM growth_analytics_links WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND is_default=0").bind(...scope,m[3]).first<any>();
  if(!link)return json({error:"analytics_link_not_found"},404);
  if(m[4]){
   if(request.method!=="POST")return json({error:"method_not_allowed"},405);
   if(!Number(row.source_limit)||row.acquisition_mode!=="channel_first"||!row.verified_at||!row.verified_bot_id||row.campaign_status==="archived"||!deps)return json({error:"analytics_source_invite_unavailable"},409);
   if(link.source_invite_url&&link.source_invite_bot_id===row.verified_bot_id&&link.source_invite_chat_id===row.general_chat_id)return json({ok:true});
   // Never blindly repeat an uncertain external side effect. Claim the exact revision first.
   const attempt=uid(),at=now(),botId=String(row.verified_bot_id),chatId=String(row.general_chat_id);
   const claim=await db.prepare(`UPDATE growth_analytics_links SET invite_attempt_id=?,invite_attempt_at=?,invite_attempt_state='creating',invite_attempt_url=NULL,invite_attempt_bot_id=?,invite_attempt_chat_id=?
     WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND is_default=0 AND source_invite_url IS ?
     AND (invite_attempt_state IS NULL OR invite_attempt_state IN ('complete','resolved'))
     AND EXISTS(SELECT 1 FROM feature_policy f JOIN customers c ON c.id=f.customer_id AND c.status='active'
       JOIN growth_assistant_policies p ON p.customer_id=f.customer_id AND p.assistant_id=growth_analytics_links.assistant_id AND p.enabled=1
       JOIN growth_campaigns g ON g.customer_id=f.customer_id AND g.assistant_id=p.assistant_id AND g.id=growth_analytics_links.campaign_id AND g.status<>'archived' AND g.acquisition_mode='channel_first'
       JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id
       WHERE f.customer_id=growth_analytics_links.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1 AND f.growth_analytics_source_limit>0 AND g.general_chat_id=? AND s.verified_bot_id=? AND s.verified_at IS NOT NULL)`)
     .bind(attempt,at,botId,chatId,...scope,link.id,link.source_invite_url??null,chatId,botId).run();
   if(!Number(claim.meta.changes||0))return json({error:"analytics_source_invite_reconciliation_required"},409);
   const mark=async(state:string,created:string|null)=>db.prepare("UPDATE growth_analytics_links SET invite_attempt_state=?,invite_attempt_url=? WHERE id=? AND customer_id=? AND invite_attempt_id=? AND invite_attempt_state IN ('creating','uncertain','unpublished')").bind(state,created,link.id,scope[0],attempt).run();
   let created:string|null=null;
   try{created=await deps.createGeneralInvite(row.assistant_id,botId,chatId,String(link.label))}catch{}
   if(!created||!invite.test(created)){await mark("uncertain",null).catch(()=>undefined);return json({error:"analytics_source_invite_reconciliation_required"},409)}
   let saved=false,definitelyNotSaved=false;
   try{
    const at=now();
    const result=await db.batch([
     db.prepare(`UPDATE growth_analytics_links SET source_invite_url=?,source_invite_bot_id=?,source_invite_chat_id=?,updated_at=?,invite_attempt_state='complete',invite_attempt_url=?
      WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND is_default=0 AND source_invite_url IS ? AND invite_attempt_id=? AND invite_attempt_state='creating'
      AND EXISTS(SELECT 1 FROM growth_campaigns g JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id
       JOIN feature_policy f ON f.customer_id=g.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1 AND f.growth_analytics_source_limit>0
       JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
       JOIN customers c ON c.id=g.customer_id AND c.status='active'
       WHERE g.customer_id=growth_analytics_links.customer_id AND g.assistant_id=growth_analytics_links.assistant_id AND g.id=growth_analytics_links.campaign_id AND g.acquisition_mode='channel_first' AND g.status<>'archived' AND g.general_chat_id=? AND s.verified_bot_id=? AND s.verified_at IS NOT NULL)`)
      .bind(created,row.verified_bot_id,row.general_chat_id,at,created,...scope,link.id,link.source_invite_url??null,attempt,row.general_chat_id,row.verified_bot_id),
     db.prepare(`INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at)
      SELECT ?,'user',?,?,'growth.analytics.source_invite.created','campaign',?,?,? WHERE changes()>0`).bind(uid(),session.userId,session.customerId,row.campaign_id,JSON.stringify({linkId:link.id}),at)
    ]);
    saved=Number(result[0]?.meta.changes||0)>0;definitelyNotSaved=!saved;
   }catch{
    // Ambiguous commit: leave the published revision untouched; retain the known URL for Ops.
    await mark("uncertain",created).catch(()=>undefined);
    return json({error:"analytics_source_invite_reconciliation_required"},409);
   }
   if(definitelyNotSaved){
    // Record the unpublished result BEFORE compensation, and never revoke a published URL.
    const recorded=await mark("unpublished",created).catch(()=>null);
    if(recorded&&Number(recorded.meta.changes||0)&&deps.revokeGeneralInvite){
     const revoked=await deps.revokeGeneralInvite(row.assistant_id,botId,chatId,created).catch(()=>false);
     if(revoked)await mark("resolved",created).catch(()=>undefined);
    }
   }
   return saved?json({ok:true}):json({error:"growth_analytics_configuration_changed"},409);
  }
  if(request.method!=="PATCH")return json({error:"method_not_allowed"},405);
  const body=await request.json<any>().catch(()=>null);
  if(!validLabel(body?.label)||typeof body.enabled!=="boolean")return json({error:"invalid_analytics_link_setting"},400);
  if(body.enabled&&(!Number(row.source_limit)||!row.verified_at||row.campaign_status==="archived"))return json({error:"analytics_source_links_unavailable"},409);
  const label=body.label.trim(),enabled=body.enabled?1:0,at=now();
  if(label===link.label&&enabled===Number(link.capture_enabled))return json({ok:true});
  try{
   const result=await db.batch([
    db.prepare(`UPDATE growth_analytics_links SET label=?,capture_enabled=?,updated_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND is_default=0
     AND EXISTS(SELECT 1 FROM feature_policy f JOIN customers c ON c.id=f.customer_id AND c.status='active'
      JOIN growth_assistant_policies p ON p.customer_id=f.customer_id AND p.assistant_id=growth_analytics_links.assistant_id AND p.enabled=1
      WHERE f.customer_id=growth_analytics_links.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1 AND (?=0 OR f.growth_analytics_source_limit>0))`)
     .bind(label,enabled,at,...scope,link.id,enabled),
    db.prepare(`INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at)
     SELECT ?,'user',?,?,'growth.analytics.link.updated','campaign',?,?,? WHERE changes()>0`).bind(uid(),session.userId,session.customerId,row.campaign_id,JSON.stringify({linkId:link.id,label,enabled:body.enabled}),at)
   ]);
   return Number(result[0]?.meta.changes||0)>0?json({ok:true}):json({error:"growth_analytics_configuration_changed"},409);
  }catch(e){if(String(e).includes("UNIQUE"))return json({error:"analytics_link_label_exists"},409);throw e}
 }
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
    ON CONFLICT(customer_id,assistant_id,campaign_id) WHERE is_default=1 DO UPDATE SET capture_enabled=excluded.capture_enabled,updated_at=excluded.updated_at
    WHERE growth_analytics_links.capture_enabled<>excluded.capture_enabled`).bind(id,enabled,at,at,session.customerId,row.assistant_id,row.campaign_id,enabled),
   db.prepare(`INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at)
    SELECT ?,'user',?,?,'growth.analytics.capture.updated','campaign',?,?,? WHERE changes()>0`).bind(uid(),session.userId,session.customerId,row.campaign_id,JSON.stringify({enabled:body.enabled}),at)
  ]);
  if(!Number(result[0]?.meta.changes||0))return json({error:"growth_analytics_configuration_changed"},409);
  return json({ok:true,enabled:body.enabled});
 }
 if(request.method!=="GET")return json({error:"method_not_allowed"},405);
 // Indexed daily aggregates; never scan the contact roster or raw events for this report.
 const scope:[string,string,string]=[session.customerId,String(row.assistant_id),String(row.campaign_id)];
 const range=analyticsDateRange(url);if(!range)return json({error:"invalid_analytics_range"},400);
 const {firstDay,lastDay}=range;
 const summaries=await db.prepare("SELECT metric,SUM(value) AS value FROM growth_analytics_daily WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND day BETWEEN ? AND ? GROUP BY metric UNION ALL SELECT 'resource_visits' AS metric,SUM(d.visits) AS value FROM growth_analytics_resource_links l JOIN growth_analytics_resource_days d ON d.link_id=l.id WHERE l.customer_id=? AND l.assistant_id=? AND l.campaign_id=? AND d.day BETWEEN ? AND ? HAVING COUNT(*)>0 UNION ALL "+workspaceUncapturedSql).bind(...scope,firstDay,lastDay,...scope,firstDay,lastDay,scope[0],firstDay*86400,(lastDay+1)*86400).all<any>();
 const totals:Record<string,number>={};let otherUncaptured=0;
 for(const item of summaries.results??[]){if(item.metric==="workspace_other_uncaptured")otherUncaptured=Number(item.value);else totals[item.metric]=Number(item.value);}
 const sourceRows=await db.prepare(`SELECT l.id,l.label,l.is_default,l.capture_enabled,
  CASE WHEN l.is_default=0 AND ?='bot_first' THEN 'bot_start' WHEN l.is_default=0 AND l.source_invite_url IS NOT NULL AND l.source_invite_bot_id=? AND l.source_invite_chat_id=? AND ? IS NOT NULL THEN 'distinct_invite' ELSE 'click_only' END AS attribution,
  SUM(v.visits) AS visits FROM growth_analytics_links l LEFT JOIN growth_analytics_link_days v ON v.link_id=l.id AND v.day BETWEEN ? AND ?
  WHERE l.customer_id=? AND l.assistant_id=? AND l.campaign_id=? GROUP BY l.id ORDER BY l.is_default DESC,l.created_at,l.id`)
  .bind(row.acquisition_mode,row.verified_bot_id??null,row.general_chat_id,row.verified_at??null,firstDay,lastDay,...scope).all<any>();
 const cohorts=await readAnalyticsCohorts(db,scope,firstDay,lastDay);
 const cohortByLink=new Map(cohorts.sources.map((s:any)=>[String(s.source_key),s]));
 const sources=(sourceRows.results??[]).map((s:any)=>({id:s.id,label:s.label,isDefault:Number(s.is_default)===1,captureEnabled:Number(s.capture_enabled)===1,attribution:s.attribution,
  trackedUrl:"https://"+publicHost+"/t/"+s.id,visits:s.visits==null?null:Number(s.visits),
  botStarts:totals["source:"+s.id+":bot_start"]??null,generalRequests:totals["source:"+s.id+":general_request"]??null,generalJoins:totals["source:"+s.id+":general_join"]??null,
  entryCohort:cohortByLink.get(String(s.id))??null}));
 if(sources.some(s=>s.visits!==null))totals.raw_visits=sources.reduce((sum,s)=>sum+(s.visits??0),0);
 const historical=await readAnalyticsHistorical(db,scope,firstDay,lastDay);
 const freshness=await db.prepare("SELECT stream,rolled_up_at FROM growth_analytics_rollup_cursors").bind().all<any>();
 const usage=await analyticsUsage(db,session.customerId);
 return json({usage:customerAnalyticsUsage(usage,session.role),workspaceEvents:{otherUncaptured},sources,cohorts,historical,sourceLimit:Number(row.source_limit),resourceLimit:Number(row.resource_limit),nativeUrl:native,trackedUrl:row.link_id?"https://"+publicHost+"/t/"+row.link_id:null,
  captureEnabled:Number(row.capture_enabled)===1,totals,range,freshness:freshness.results??[],coverage:"observed_events_only",firstEnabledAt:row.first_enabled_at??null});
}

/** One indexed lookup; no synchronous analytics write, no queue, no logs.
 * Keep forwarding even after entitlement/capture revoke. No arbitrary target parameter.
 * No cache until a safe invalidation strategy and cost benchmark are available.
 */
export async function handleGrowthAnalyticsRedirect(request:Request,db:D1Database,ctx?:Background):Promise<Response>{
 const url=new URL(request.url),slug=url.pathname.slice(3);
 if(!opaque.test(slug))return new Response("Link unavailable",{status:404,headers:baseHeaders});
 if(!["GET","HEAD"].includes(request.method))return new Response("Method not allowed",{status:405,headers:{...baseHeaders,allow:"GET, HEAD"}});
 const row=await db.prepare("SELECT "+fields+",iif(COALESCE(q.used,0)<fp.growth_analytics_monthly_limit+COALESCE(q.extra,0),1,0) AS has_quota "+joinsBase+linkJoin+" LEFT JOIN growth_analytics_months q ON q.customer_id=g.customer_id AND q.period=strftime(\'%Y-%m\',\'now\') WHERE l.id=?").bind(slug).first<any>();
 const target=row&&analyticsLinkTarget(row);
 if(!target)return new Response("Link unavailable",{status:404,headers:baseHeaders});
 const preview=/prefetch|prerender|preview/i.test((request.headers.get("purpose")||"")+" "+(request.headers.get("sec-purpose")||""))||/facebookexternalhit|telegrambot|twitterbot|slackbot|discordbot|linkedinbot|whatsapp|bingbot|googlebot/i.test(request.headers.get("user-agent")||"");
 if(request.method==="GET"&&!preview&&ctx&&Number(row.has_quota)===1&&Number(row.collection_paused)===0&&Number(row.entitled)===1&&Number(row.capture_enabled)===1&&(Number(row.is_default)===1||Number(row.source_limit)>0)&&row.campaign_status!=="archived"&&row.verified_at&&admitAnalyticsVisit(request,"t:"+slug)){
  // Atomic recheck prevents delayed writes after owner/Operator revocation.
  // Raw requests, not human or unique counts. Best effort, no retries.
  ctx.waitUntil(db.prepare(`INSERT INTO growth_analytics_link_days(link_id,day,visits)
   SELECT l.id,CAST(unixepoch()/86400 AS INTEGER),1 FROM growth_analytics_links l
   JOIN feature_policy fp ON fp.customer_id=l.customer_id AND fp.growth_analytics_enabled=1 AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1 AND fp.growth_analytics_paused=0
   JOIN customers c ON c.id=l.customer_id AND c.status='active'
   JOIN growth_assistant_policies p ON p.customer_id=l.customer_id AND p.assistant_id=l.assistant_id AND p.enabled=1
   JOIN growth_campaigns g ON g.customer_id=l.customer_id AND g.assistant_id=l.assistant_id AND g.id=l.campaign_id AND g.status<>'archived'
   JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id AND s.verified_at IS NOT NULL
   WHERE l.id=? AND l.capture_enabled=1 AND (l.is_default=1 OR fp.growth_analytics_source_limit>0)
   ON CONFLICT(link_id,day) DO UPDATE SET visits=visits+1`).bind(slug).run().catch(()=>undefined));
 }
 return new Response(null,{status:302,headers:{...baseHeaders,location:target}});
}

/** Bound cleanup; existing hourly cron, no additional schedule or per-visit job. */
export async function purgeGrowthAnalyticsVisits(db:D1Database,at=now()):Promise<void>{
 await db.prepare("DELETE FROM growth_analytics_link_days WHERE (link_id,day) IN (SELECT link_id,day FROM growth_analytics_link_days WHERE day<? ORDER BY day LIMIT 2000)").bind(Math.floor(at/86400)-366).run();
 await purgeAnalyticsResourceDays(db,at);
}

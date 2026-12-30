import {admitAnalyticsVisit} from "./analytics-admission.ts";
import {analyticsDateRange} from "./analytics-range.ts";
/** Optional external public resource tracking. Never wraps protected invites, auth/payment or recovery links.
 * No per-send lookup: opted-in action config carries the wrapper, and old issued wrappers still forward.
 */
type Scope=[string,string,string];
type Session={customerId:string;userId:string;role:"owner"|"admin"|"member"};
type Background={waitUntil(p:Promise<unknown>):void};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const headers={"cache-control":"no-store","referrer-policy":"no-referrer"};
const now=()=>Math.floor(Date.now()/1000);
const uid=()=>crypto.randomUUID().replaceAll("-","");
const slugPattern=/^[a-f0-9]{32}$/;
export function normalizeAnalyticsPublicResource(input:unknown,publicHost:string):string|null{
 if(typeof input!=="string"||input.length>2048||/[\x00-\x20\x7f]/.test(input))return null;
 try{
  const u=new URL(input),h=u.hostname.toLowerCase().replace(/\.$/,"");
  if(u.protocol!=="https:"||u.username||u.password||u.port||!h.includes(".")||/^[0-9.]+$/.test(h)||h.includes(":")||/\.(local|localhost|internal|test|invalid)$/.test(h)||h==="t.me"||h.endsWith(".t.me")||h==="telegram.me"||h.endsWith(".telegram.me")||h==="telegram.dog"||h.endsWith(".telegram.dog")||h==="telegram.org"||h.endsWith(".telegram.org")||h===publicHost.toLowerCase()||h==="mkety.app"||h.endsWith(".mkety.app")||h==="mkety.com"||h.endsWith(".mkety.com"))return null;
  if(/(?:^|[\/_-])(?:auth|login|password|reset|recovery|checkout|payment|oauth|verify|verification|secret|token)(?:$|[\/_-])/i.test(decodeURIComponent(u.pathname)))return null;
  let sensitive=false;u.searchParams.forEach((_value,key)=>{if(/token|secret|password|session|signature|auth|payment/i.test(key))sensitive=true});if(sensitive)return null;
  return u.toString();
 }catch{return null}
}
function configured(row:any,host:string){if(row.kind!=="content")return null;try{const c=JSON.parse(row.config_json||"{}");return normalizeAnalyticsPublicResource(c.resourceLink?.url,host)}catch{return null}}
export async function handleAnalyticsResources(request:Request,db:D1Database,session:Session,scope:Scope,host:string,limit:number):Promise<Response>{
 const url=new URL(request.url);
 if(request.method==="GET"){
  const range=analyticsDateRange(url);if(!range)return json({error:"invalid_analytics_range"},400);
  const {firstDay,lastDay}=range;
  const actions=await db.prepare("SELECT id,label,kind,config_json FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY id LIMIT 201").bind(...scope).all<any>();
  const links=await db.prepare(`SELECT l.id,l.action_id,l.label,l.capture_enabled,SUM(d.visits) AS visits
   FROM growth_analytics_resource_links l LEFT JOIN growth_analytics_resource_days d ON d.link_id=l.id AND d.day BETWEEN ? AND ?
   WHERE l.customer_id=? AND l.assistant_id=? AND l.campaign_id=? GROUP BY l.id ORDER BY l.created_at,l.id`).bind(firstDay,lastDay,...scope).all<any>();
  const metrics=await db.prepare("SELECT substr(metric,8) AS action_id,SUM(value) AS actions FROM growth_analytics_daily WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND day BETWEEN ? AND ? AND metric LIKE 'action:%' GROUP BY metric").bind(...scope,firstDay,lastDay).all<any>();
  const counts=new Map((metrics.results??[]).map(r=>[String(r.action_id),Number(r.actions)]));
  const candidates=(actions.results??[]).slice(0,200).map(a=>({id:a.id,label:a.label,eligible:Boolean(configured(a,host)),actions:counts.get(String(a.id))??null}));
  return json({limit,candidates,partial:(actions.results??[]).length>200,links:(links.results??[]).map(l=>({...l,trackedUrl:"https://"+host+"/r/"+l.id}))});
 }
 if(request.method!=="POST")return json({error:"method_not_allowed"},405);
 if(session.role!=="owner")return json({error:"owner_required"},403);
 const body=await request.json<any>().catch(()=>null);
 if(typeof body?.actionId!=="string"||body.actionId.length>160||typeof body.enabled!=="boolean"||body.confirmed!==true)return json({error:"analytics_resource_confirmation_required"},400);
 const action=await db.prepare("SELECT id,label,kind,config_json FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?").bind(...scope,body.actionId).first<any>();
 if(!action)return json({error:"growth_action_not_found"},404);
 const at=now();
 if(!body.enabled){
  // No change to old link destinations. Remove future wrapping and stop optional capture.
  await db.batch([
   db.prepare("UPDATE growth_analytics_resource_links SET capture_enabled=0,updated_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_id=? AND capture_enabled=1").bind(at,...scope,action.id),
   db.prepare("UPDATE growth_actions SET config_json=json_remove(config_json,'$.analyticsTrackedResource') WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND json_valid(config_json) AND json_type(config_json,'$.analyticsTrackedResource')='object'").bind(...scope,action.id),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) VALUES (?,'user',?,?,'growth.analytics.resource.disabled','growth_action',?,?)").bind(uid(),session.userId,scope[0],action.id,at)
  ]);
  return json({ok:true});
 }
 const target=configured(action,host);
 if(!limit||!target)return json({error:"analytics_resource_not_eligible"},409);
 const existing=await db.prepare("SELECT id FROM growth_analytics_resource_links WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_id=? AND target_url=?").bind(...scope,action.id,target).first<any>();
 const linkId=String(existing?.id??uid()),wrapper="https://"+host+"/r/"+linkId;
 // All writes conditional on current scope, exact existing config and current Ops policy.
 const condition=`EXISTS(SELECT 1 FROM feature_policy f JOIN customers c ON c.id=f.customer_id AND c.status='active'
  JOIN growth_assistant_policies p ON p.customer_id=f.customer_id AND p.assistant_id=? AND p.enabled=1
  JOIN growth_campaigns g ON g.customer_id=f.customer_id AND g.assistant_id=p.assistant_id AND g.id=? AND g.status<>'archived'
  WHERE f.customer_id=? AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1 AND f.growth_analytics_resource_limit>0)`;
 const checks=[scope[1],scope[2],scope[0]];
 const result=await db.batch([
  db.prepare(`INSERT INTO growth_analytics_resource_links(id,customer_id,assistant_id,campaign_id,action_id,label,target_url,capture_enabled,created_at,updated_at)
   SELECT ?,?,?,?,?,?,?,1,?,? WHERE ${condition} AND EXISTS(SELECT 1 FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND config_json=?)
   AND (EXISTS(SELECT 1 FROM growth_analytics_resource_links WHERE id=?) OR (SELECT COUNT(*) FROM growth_analytics_resource_links WHERE customer_id=? AND assistant_id=? AND campaign_id=?)<(SELECT growth_analytics_resource_limit FROM feature_policy WHERE customer_id=?))
   ON CONFLICT(id) DO UPDATE SET capture_enabled=1,updated_at=excluded.updated_at`).bind(linkId,...scope,action.id,String(action.label).slice(0,120),target,at,at,...checks,...scope,action.id,action.config_json,linkId,...scope,scope[0]),
  db.prepare(`UPDATE growth_actions SET config_json=json_set(config_json,'$.analyticsTrackedResource',json_object('original',?,'url',?)) WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND config_json=? AND changes()>0`).bind(target,wrapper,...scope,action.id,action.config_json),
  db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at) SELECT ?,'user',?,?,'growth.analytics.resource.enabled','growth_action',?,?,? WHERE changes()>0").bind(uid(),session.userId,scope[0],action.id,JSON.stringify({linkId}),at)
 ]);
 return Number(result[1]?.meta.changes||0)?json({ok:true,trackedUrl:wrapper}):json({error:"analytics_resource_limit_or_configuration"},409);
}
export async function handleAnalyticsResourceRedirect(request:Request,db:D1Database,host:string,ctx?:Background):Promise<Response>{
 const url=new URL(request.url),id=url.pathname.slice(3);
 if(!slugPattern.test(id))return new Response("Link unavailable",{status:404,headers});
 if(!["GET","HEAD"].includes(request.method))return new Response("Method not allowed",{status:405,headers:{...headers,allow:"GET, HEAD"}});
 const row=await db.prepare(`SELECT l.target_url,l.capture_enabled,
 iif(f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1 AND f.growth_analytics_paused=0 AND f.growth_analytics_resource_limit>0 AND c.status='active' AND p.enabled=1 AND g.status<>'archived' AND COALESCE(q.used,0)<f.growth_analytics_monthly_limit+COALESCE(q.extra,0) AND EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=l.customer_id AND a.assistant_id=l.assistant_id AND a.campaign_id=l.campaign_id AND a.id=l.action_id AND a.kind='content' AND json_valid(a.config_json) AND json_extract(a.config_json,'$.analyticsTrackedResource.url')=?),1,0) AS entitled
 FROM growth_analytics_resource_links l JOIN feature_policy f ON f.customer_id=l.customer_id JOIN customers c ON c.id=l.customer_id
 JOIN growth_campaigns g ON g.customer_id=l.customer_id AND g.assistant_id=l.assistant_id AND g.id=l.campaign_id
 LEFT JOIN growth_assistant_policies p ON p.customer_id=l.customer_id AND p.assistant_id=l.assistant_id LEFT JOIN growth_analytics_months q ON q.customer_id=l.customer_id AND q.period=strftime('%Y-%m','now') WHERE l.id=?`).bind('https://'+host+'/r/'+id,id).first<any>();
 const target=normalizeAnalyticsPublicResource(row?.target_url,host);
 if(!target)return new Response("Link unavailable",{status:404,headers});
 const preview=/prefetch|prerender|preview/i.test((request.headers.get("purpose")||"")+" "+(request.headers.get("sec-purpose")||""))||/facebookexternalhit|telegrambot|twitterbot|slackbot|discordbot|linkedinbot|whatsapp|bingbot|googlebot/i.test(request.headers.get("user-agent")||"");
 if(request.method==="GET"&&!preview&&ctx&&Number(row.entitled)===1&&Number(row.capture_enabled)===1&&admitAnalyticsVisit(request,"r:"+id))
  ctx.waitUntil(db.prepare("INSERT INTO growth_analytics_resource_days(link_id,day,visits) VALUES (?,CAST(unixepoch()/86400 AS INTEGER),1) ON CONFLICT(link_id,day) DO UPDATE SET visits=visits+1").bind(id).run().catch(()=>undefined));
 return new Response(null,{status:302,headers:{...headers,location:target}});
}
export async function purgeAnalyticsResourceDays(db:D1Database,at:number){
 await db.prepare("DELETE FROM growth_analytics_resource_days WHERE (link_id,day) IN (SELECT link_id,day FROM growth_analytics_resource_days WHERE day<? ORDER BY day LIMIT 2000)").bind(Math.floor(at/86400)-366).run();
}

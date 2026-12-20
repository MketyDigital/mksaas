import { growthActionMarkup, normalizeGrowthAdminUrl } from "./telegram.ts";
import { growthEnabled } from "./policy.ts";
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const now=()=>Math.floor(Date.now()/1000);
const validId=(x:unknown):x is string=>typeof x==="string"&&x.length>0&&x.length<=160;
const validKey=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z0-9_-]{1,48}$/.test(x);
const validAudience=(x:unknown)=>["all","non_vip","vip"].includes(String(x));
type Session={customerId:string;userId:string;role:"owner"|"admin"|"member"};
export function normalizeScheduledActions(input:any):{actionMode:"callback"|"deep_link";actionKeys:string[]}{
 const mode=input?.actionMode??"callback",keys=input?.actionKeys??[];
 if(!["callback","deep_link"].includes(mode)||!Array.isArray(keys)||keys.length>8||keys.some(k=>!validKey(k))||new Set(keys).size!==keys.length)throw Error("invalid_growth_schedule_actions");
 return {actionMode:mode,actionKeys:keys};
}
async function scheduledActionsValid(db:D1Database,scope:string[],username:string,settings:{actionMode:"callback"|"deep_link";actionKeys:string[]}){
 if(!settings.actionKeys.length)return true;
 const keys=settings.actionKeys;
 const result=await db.prepare("SELECT action_key,label,kind,config_json FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_key IN ("+keys.map(()=>"?").join(",")+")").bind(...scope,...keys).all<any>();
 try{
  const choices=keys.map(key=>{const a=result.results?.find(x=>x.action_key===key);if(!a)throw Error("missing_action");return {key,label:String(a.label),url:a.kind==="url"?normalizeGrowthAdminUrl(String(JSON.parse(a.config_json||"{}").url||"")):undefined}});
  growthActionMarkup(settings.actionMode,username||"ExampleBot",choices);
  return true;
 }catch{return false}
}
export function normalizeSequence(body:any){
 if(!validKey(body?.key)||typeof body?.name!=="string"||!body.name.trim()||body.name.length>120||!Array.isArray(body.steps)||body.steps.length<1||body.steps.length>30)throw Error("invalid_growth_sequence");
 const steps=body.steps.map((s:any,i:number)=>{
  if(!validId(s?.contentId)||!validAudience(s?.audience)||!Number.isSafeInteger(s?.delaySeconds)||s.delaySeconds<0||s.delaySeconds>90*86400)throw Error("invalid_growth_step");
  return {step:i,contentId:s.contentId,audience:body.automatic===true?"non_vip":s.audience,delaySeconds:s.delaySeconds,...normalizeScheduledActions(s)};
 });
 return {key:body.key,name:body.name.trim(),automatic:body.automatic===true,steps};
}
export async function enrollGrowthContact(db:D1Database,scope:{customerId:string;assistantId:string;campaignId:string;contactId:string},key:string,version:number,timestamp=now()){
 if(!validKey(key)||!Number.isSafeInteger(version)||version<1)return false;
 const result=await db.prepare(`INSERT OR IGNORE INTO growth_enrollments(id,customer_id,assistant_id,campaign_id,contact_id,sequence_key,version,next_step,next_due_at,status)
 SELECT ?,ct.customer_id,ct.assistant_id,ct.campaign_id,ct.id,st.sequence_key,st.version,0,?+st.delay_seconds,'active'
 FROM growth_contacts ct JOIN growth_steps st ON st.customer_id=ct.customer_id AND st.assistant_id=ct.assistant_id AND st.campaign_id=ct.campaign_id AND st.sequence_key=? AND st.version=? AND st.step_number=0
 JOIN growth_campaigns g ON g.id=ct.campaign_id AND g.customer_id=ct.customer_id AND g.assistant_id=ct.assistant_id AND g.status='active'
 JOIN growth_assistant_policies p ON p.customer_id=ct.customer_id AND p.assistant_id=ct.assistant_id AND p.enabled=1
 JOIN feature_policy fp ON fp.customer_id=ct.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
 WHERE ct.customer_id=? AND ct.assistant_id=? AND ct.campaign_id=? AND ct.id=? AND ct.reachability='eligible' AND ct.consent_state='granted'`)
 .bind(crypto.randomUUID(),timestamp,key,version,scope.customerId,scope.assistantId,scope.campaignId,scope.contactId).run();
 return Number(result.meta.changes||0)>0;
}
export async function handleGrowthScheduleApi(request:Request,db:D1Database,session:Session,row:any,path:string[]):Promise<Response|null>{
 const kind=path[4];if(!["sequences","broadcasts","delivery-summary"].includes(kind))return null;
 if(!["owner","admin"].includes(session.role)||row.customer_id!==session.customerId)return json({error:"forbidden"},403);
 const scope=[session.customerId,String(row.assistant_id),String(row.id)];
 if(request.method==="GET"&&path.length===5){
  if(kind==="sequences"){
   const data=await db.prepare("SELECT q.*, (SELECT COUNT(*) FROM growth_steps st WHERE st.customer_id=q.customer_id AND st.assistant_id=q.assistant_id AND st.campaign_id=q.campaign_id AND st.sequence_key=q.sequence_key AND st.version=q.version) AS step_count FROM growth_sequences q WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY created_at DESC LIMIT 50").bind(...scope).all();
   return json({sequences:data.results??[]});
  }
  if(kind==="broadcasts"){
   const data=await db.prepare("SELECT id,content_id,audience,due_at,status,created_at,expanded_at FROM growth_broadcasts WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY created_at DESC LIMIT 50").bind(...scope).all();
   return json({broadcasts:data.results??[]});
  }
  const [data,audience,enrollments,broadcasts,settings]=await Promise.all([
   db.prepare("SELECT id,status,audience,due_at,telegram_message_id,last_error,updated_at,broadcast_id,enrollment_id FROM growth_deliveries WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY created_at DESC LIMIT 100").bind(...scope).all(),
   db.prepare(`SELECT COUNT(*) AS captured,COALESCE(SUM(reachability='eligible' AND private_chat_id IS NOT NULL),0) AS reachable,
    COALESCE(SUM(reachability='eligible' AND private_chat_id IS NOT NULL AND consent_state='granted'),0) AS eligible,
    COALESCE(SUM(reachability='eligible' AND private_chat_id IS NOT NULL AND consent_state='unknown'),0) AS updates_not_enabled,
    COALESCE(SUM(consent_state='withdrawn'),0) AS stopped,COALESCE(SUM(reachability='blocked'),0) AS blocked
    FROM (SELECT reachability,private_chat_id,consent_state FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY id LIMIT 10001)`).bind(...scope).first(),
   db.prepare(`SELECT sequence_key,version,status,COUNT(*) AS count,MIN(CASE WHEN status='active' THEN next_due_at END) AS next_due_at
    FROM (SELECT sequence_key,version,status,next_due_at FROM growth_enrollments WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY id LIMIT 10001)
    GROUP BY sequence_key,version,status`).bind(...scope).all(),
   db.prepare(`SELECT b.id,b.status,b.expanded_at,
     (SELECT COUNT(*) FROM growth_deliveries d WHERE d.broadcast_id=b.id AND d.customer_id=b.customer_id AND d.assistant_id=b.assistant_id AND d.campaign_id=b.campaign_id) AS recipients,
     (SELECT COUNT(*) FROM growth_deliveries d WHERE d.broadcast_id=b.id AND d.customer_id=b.customer_id AND d.assistant_id=b.assistant_id AND d.campaign_id=b.campaign_id AND d.status='sent') AS sent,
     (SELECT COUNT(*) FROM growth_deliveries d WHERE d.broadcast_id=b.id AND d.customer_id=b.customer_id AND d.assistant_id=b.assistant_id AND d.campaign_id=b.campaign_id AND d.status IN ('failed','suppressed','unknown')) AS unsuccessful
    FROM growth_broadcasts b WHERE b.customer_id=? AND b.assistant_id=? AND b.campaign_id=? ORDER BY b.created_at DESC LIMIT 50`).bind(...scope).all(),
   db.prepare("SELECT auto_sequence_key,auto_sequence_version FROM growth_campaign_settings WHERE customer_id=? AND assistant_id=? AND campaign_id=?").bind(...scope).first()
  ]);
  return json({deliveries:data.results??[],audience,enrollments:enrollments.results??[],broadcasts:broadcasts.results??[],settings,summaryCap:10001});
 }
 if(kind==="broadcasts"&&path.length===6&&request.method==="PATCH"){
  const body=await request.json<any>().catch(()=>null);if(body?.action!=="cancel")return json({error:"invalid_growth_broadcast_action"},400);
  const result=await db.prepare("UPDATE growth_broadcasts SET status='cancelled' WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND status IN ('draft','scheduled','processing','paused')").bind(...scope,path[5]).run();
  return Number(result.meta.changes||0)?json({ok:true}):json({error:"growth_broadcast_not_cancellable"},409);
 }
 if(!await growthEnabled(db,scope[0],scope[1]))return json({error:"growth_not_enabled"},403);
 if(request.method!=="POST"||path.length!==5)return json({error:"method_not_allowed"},405);
 const body=await request.json<any>().catch(()=>null),at=now();
 const contentExists=async(id:string)=>Boolean(await db.prepare("SELECT id FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND (kind='text' OR source_bot_id=?)").bind(...scope,id,row.verified_bot_id??"").first());
 if(kind==="sequences"){
  let seq;try{seq=normalizeSequence(body)}catch{return json({error:"invalid_growth_sequence"},400)}
  if(!["draft","paused","active"].includes(row.status))return json({error:"growth_campaign_archived"},409);
  for(const s of seq.steps){if(!await contentExists(s.contentId))return json({error:"growth_content_not_found"},404);if(!await scheduledActionsValid(db,scope,row.verified_bot_username,s))return json({error:"growth_schedule_actions_invalid"},400)}
  const latest=await db.prepare("SELECT COALESCE(MAX(version),0) AS version FROM growth_sequences WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND sequence_key=?").bind(...scope,seq.key).first<any>();
  const version=Number(latest?.version||0)+1,id=crypto.randomUUID();
  try{await db.batch([
   db.prepare("INSERT INTO growth_sequences(id,customer_id,assistant_id,campaign_id,sequence_key,version,name,created_at) VALUES (?,?,?,?,?,?,?,?)").bind(id,...scope,seq.key,version,seq.name,at),
   ...seq.steps.map((s:any)=>db.prepare("INSERT INTO growth_steps(id,customer_id,assistant_id,campaign_id,sequence_key,version,step_number,delay_seconds,content_id,audience,action_mode,action_keys_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").bind(crypto.randomUUID(),...scope,seq.key,version,s.step,s.delaySeconds,s.contentId,s.audience,s.actionMode,JSON.stringify(s.actionKeys))),
   ...(seq.automatic?[db.prepare("UPDATE growth_campaign_settings SET auto_sequence_key=?,auto_sequence_version=?,updated_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=?").bind(seq.key,version,at,...scope)]:[])
  ])}catch{return json({error:"growth_sequence_conflict"},409)}
  return json({id,key:seq.key,version},201);
 }
 if(kind==="broadcasts"){
  if(!["draft","paused","active"].includes(row.status))return json({error:"growth_campaign_archived"},409);
  if(!validId(body?.contentId)||!validAudience(body?.audience)||!Number.isSafeInteger(body?.dueAt)||body.dueAt<at-60||body.dueAt>at+365*86400)return json({error:"invalid_growth_broadcast"},400);
  if(!await contentExists(body.contentId))return json({error:"growth_content_not_found"},404);
  let actions;try{actions=normalizeScheduledActions(body)}catch{return json({error:"growth_schedule_actions_invalid"},400)}
  if(!await scheduledActionsValid(db,scope,row.verified_bot_username,actions))return json({error:"growth_schedule_actions_invalid"},400);
  const id=crypto.randomUUID();
  await db.prepare("INSERT INTO growth_broadcasts(id,customer_id,assistant_id,campaign_id,content_id,audience,due_at,status,created_at,action_mode,action_keys_json) VALUES (?,?,?,?,?,?,?,'scheduled',?,?,?)").bind(id,...scope,body.contentId,body.audience,body.dueAt,at,actions.actionMode,JSON.stringify(actions.actionKeys)).run();
  return json({id,status:"scheduled"},201);
 }
 return json({error:"method_not_allowed"},405);
}

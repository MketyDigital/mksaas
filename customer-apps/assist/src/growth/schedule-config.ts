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
 WHERE ct.customer_id=? AND ct.assistant_id=? AND ct.campaign_id=? AND ct.id=? AND ct.reachability='eligible' AND ct.private_chat_id IS NOT NULL AND (ct.consent_state='granted' OR (ct.consent_state='unknown' AND EXISTS(SELECT 1 FROM growth_campaign_settings s WHERE s.customer_id=ct.customer_id AND s.assistant_id=ct.assistant_id AND s.campaign_id=ct.campaign_id AND s.external_consent_enabled=1 AND s.consent_attested_at IS NOT NULL)))`)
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
   const data=await db.prepare("SELECT id,content_id,audience,due_at,status,created_at,expanded_at,recipient_cursor,audience_cutoff_at,action_mode,action_keys_json FROM growth_broadcasts WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY created_at DESC LIMIT 50").bind(...scope).all();
   return json({broadcasts:data.results??[]});
  }
  const [data,audience,enrollments,broadcasts,settings]=await Promise.all([
   db.prepare("SELECT d.id,d.status,d.audience,d.due_at,d.telegram_message_id,d.last_error,d.updated_at,d.broadcast_id,d.enrollment_id,d.attempts,ct.first_name,ct.telegram_user_id FROM growth_deliveries d JOIN growth_contacts ct ON ct.customer_id=d.customer_id AND ct.assistant_id=d.assistant_id AND ct.campaign_id=d.campaign_id AND ct.id=d.contact_id WHERE d.customer_id=? AND d.assistant_id=? AND d.campaign_id=? ORDER BY d.updated_at DESC,d.id LIMIT 100").bind(...scope).all(),
   db.prepare(`SELECT COUNT(*) AS captured,COALESCE(SUM(reachability='eligible' AND private_chat_id IS NOT NULL),0) AS reachable,
    COALESCE(SUM(reachability='eligible' AND private_chat_id IS NOT NULL AND (consent_state='granted' OR (consent_state='unknown' AND upstream=1))),0) AS eligible,
    COALESCE(SUM(reachability='eligible' AND private_chat_id IS NOT NULL AND consent_state='unknown' AND upstream=0),0) AS updates_not_enabled,
    COALESCE(SUM(consent_state='withdrawn'),0) AS stopped,COALESCE(SUM(reachability='blocked'),0) AS blocked,
    COALESCE(SUM(reachability='eligible' AND private_chat_id IS NOT NULL AND (consent_state='granted' OR (consent_state='unknown' AND upstream=1)) AND vip_membership='unknown'),0) AS eligible_vip_unknown,
    COALESCE(SUM(reachability='eligible' AND private_chat_id IS NOT NULL AND (consent_state='granted' OR (consent_state='unknown' AND upstream=1)) AND vip_membership IN ('left','not_member','requested')),0) AS eligible_non_vip
    FROM (SELECT reachability,private_chat_id,consent_state,vip_membership,EXISTS(SELECT 1 FROM growth_campaign_settings s WHERE s.customer_id=ct.customer_id AND s.assistant_id=ct.assistant_id AND s.campaign_id=ct.campaign_id AND s.external_consent_enabled=1 AND s.consent_attested_at IS NOT NULL) AS upstream FROM growth_contacts ct WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY id LIMIT 10001)`).bind(...scope).first(),
   db.prepare(`SELECT sequence_key,version,status,COUNT(*) AS count,MIN(CASE WHEN status='active' THEN next_due_at END) AS next_due_at
    FROM (SELECT sequence_key,version,status,next_due_at FROM growth_enrollments WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY id LIMIT 10001)
    GROUP BY sequence_key,version,status`).bind(...scope).all(),
   db.prepare(`SELECT b.id,b.status,b.expanded_at,
     (SELECT COUNT(*) FROM growth_deliveries d WHERE d.broadcast_id=b.id AND d.customer_id=b.customer_id AND d.assistant_id=b.assistant_id AND d.campaign_id=b.campaign_id) AS recipients,
     (SELECT COUNT(*) FROM growth_deliveries d WHERE d.broadcast_id=b.id AND d.customer_id=b.customer_id AND d.assistant_id=b.assistant_id AND d.campaign_id=b.campaign_id AND d.status='sent') AS sent,
     (SELECT COUNT(*) FROM growth_deliveries d WHERE d.broadcast_id=b.id AND d.customer_id=b.customer_id AND d.assistant_id=b.assistant_id AND d.campaign_id=b.campaign_id AND d.status IN ('failed','suppressed','unknown')) AS unsuccessful,
     (SELECT COUNT(*) FROM growth_deliveries d WHERE d.broadcast_id=b.id AND d.customer_id=b.customer_id AND d.assistant_id=b.assistant_id AND d.campaign_id=b.campaign_id AND d.status IN ('scheduled','processing')) AS pending
    FROM growth_broadcasts b WHERE b.customer_id=? AND b.assistant_id=? AND b.campaign_id=? ORDER BY b.created_at DESC LIMIT 50`).bind(...scope).all(),
   db.prepare("SELECT auto_sequence_key,auto_sequence_version FROM growth_campaign_settings WHERE customer_id=? AND assistant_id=? AND campaign_id=?").bind(...scope).first()
  ]);
  return json({deliveries:data.results??[],audience,enrollments:enrollments.results??[],broadcasts:broadcasts.results??[],settings,summaryCap:10001});
 }
 if(kind==="sequences"&&path.length===6&&request.method==="GET"){
  const q=await db.prepare("SELECT * FROM growth_sequences WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?").bind(...scope,path[5]).first<any>();
  if(!q)return json({error:"growth_sequence_not_found"},404);
  const steps=await db.prepare("SELECT step_number,content_id,audience,delay_seconds,action_mode,action_keys_json FROM growth_steps WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND sequence_key=? AND version=? ORDER BY step_number").bind(...scope,q.sequence_key,q.version).all();
  return json({sequence:q,steps:steps.results??[]});
 }
 if(kind==="sequences"&&path.length===6&&request.method==="DELETE"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  const body=await request.json<any>().catch(()=>null);
  if(body?.confirmed!==true)return json({error:"growth_confirmation_required"},400);
  const q=await db.prepare("SELECT sequence_key,version FROM growth_sequences WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?").bind(...scope,path[5]).first<any>();
  if(!q)return json({error:"growth_sequence_not_found"},404);
  const result=await db.batch([
   db.prepare(`DELETE FROM growth_sequences WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?
    AND EXISTS(SELECT 1 FROM growth_campaigns g JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id WHERE g.id=growth_sequences.campaign_id AND g.customer_id=growth_sequences.customer_id AND g.assistant_id=growth_sequences.assistant_id AND (g.status IN ('draft','paused') OR (g.status='active' AND NOT EXISTS(SELECT 1 FROM growth_enrollments e WHERE e.customer_id=growth_sequences.customer_id AND e.assistant_id=growth_sequences.assistant_id AND e.campaign_id=growth_sequences.campaign_id AND e.sequence_key=growth_sequences.sequence_key AND e.version=growth_sequences.version))))
    AND NOT EXISTS(SELECT 1 FROM growth_campaign_settings s WHERE s.customer_id=growth_sequences.customer_id AND s.assistant_id=growth_sequences.assistant_id AND s.campaign_id=growth_sequences.campaign_id AND s.auto_sequence_key=growth_sequences.sequence_key AND s.auto_sequence_version=growth_sequences.version)
    AND (?=1 OR NOT EXISTS(SELECT 1 FROM growth_enrollments e WHERE e.customer_id=growth_sequences.customer_id AND e.assistant_id=growth_sequences.assistant_id AND e.campaign_id=growth_sequences.campaign_id AND e.sequence_key=growth_sequences.sequence_key AND e.version=growth_sequences.version))
    AND NOT EXISTS(SELECT 1 FROM growth_deliveries d JOIN growth_enrollments e ON e.id=d.enrollment_id AND e.customer_id=d.customer_id AND e.assistant_id=d.assistant_id AND e.campaign_id=d.campaign_id WHERE e.customer_id=growth_sequences.customer_id AND e.assistant_id=growth_sequences.assistant_id AND e.campaign_id=growth_sequences.campaign_id AND e.sequence_key=growth_sequences.sequence_key AND e.version=growth_sequences.version AND d.status='processing')
    AND NOT EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=growth_sequences.customer_id AND a.assistant_id=growth_sequences.assistant_id AND a.campaign_id=growth_sequences.campaign_id AND a.kind='sequence' AND json_extract(a.config_json,'$.sequenceKey')=growth_sequences.sequence_key AND json_extract(a.config_json,'$.sequenceVersion')=growth_sequences.version)`).bind(...scope,path[5],body.deleteHistory===true?1:0),
   db.prepare("DELETE FROM growth_steps WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND sequence_key=? AND version=? AND NOT EXISTS(SELECT 1 FROM growth_sequences q WHERE q.customer_id=? AND q.assistant_id=? AND q.campaign_id=? AND q.sequence_key=? AND q.version=?)").bind(...scope,q.sequence_key,q.version,...scope,q.sequence_key,q.version),
   db.prepare("DELETE FROM growth_enrollments WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND sequence_key=? AND version=? AND NOT EXISTS(SELECT 1 FROM growth_sequences q WHERE q.customer_id=? AND q.assistant_id=? AND q.campaign_id=? AND q.sequence_key=? AND q.version=?)").bind(...scope,q.sequence_key,q.version,...scope,q.sequence_key,q.version)
  ]);
  return Number(result[0]?.meta.changes||0)?json({ok:true}):json({error:"growth_item_in_use_or_changed"},409);
 }
 if(kind==="sequences"&&path.length===6&&request.method==="PATCH"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  const body=await request.json<any>().catch(()=>null);
  if(body?.action==="edit"){
   if(body.confirmed!==true||!(body.expectedToken===null||typeof body.expectedToken==="string")||typeof body.restart!=="boolean")return json({error:"growth_confirmation_required"},400);
   if(!await growthEnabled(db,scope[0],scope[1]))return json({error:"growth_not_enabled"},403);
   let seq;try{seq=normalizeSequence(body)}catch{return json({error:"invalid_growth_sequence"},400)}
   const q=await db.prepare("SELECT * FROM growth_sequences WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?").bind(...scope,path[5]).first<any>();
   if(!q||q.sequence_key!==seq.key)return json({error:"growth_sequence_not_found"},404);
   for(const step of seq.steps){
    if(!await db.prepare("SELECT 1 FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND studio_archived_at IS NULL AND (kind='text' OR source_bot_id=?)").bind(...scope,step.contentId,row.verified_bot_id??"").first())return json({error:"growth_content_not_found"},404);
    if(!await scheduledActionsValid(db,scope,row.verified_bot_username,step))return json({error:"growth_schedule_actions_invalid"},400);
   }
   const token=crypto.randomUUID(),at=now();
   const ownsEdit="EXISTS(SELECT 1 FROM growth_sequences q WHERE q.customer_id=? AND q.assistant_id=? AND q.campaign_id=? AND q.id=? AND q.edit_token=?)";
   const marker=[...scope,q.id,token],key=[...scope,q.sequence_key,q.version];
   try{
    const result=await db.batch([
     db.prepare(`UPDATE growth_sequences SET name=?,edit_token=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND edit_token IS ?
      AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.customer_id=growth_sequences.customer_id AND g.assistant_id=growth_sequences.assistant_id AND g.id=growth_sequences.campaign_id AND (g.status IN ('draft','paused') OR (g.status='active' AND NOT EXISTS(SELECT 1 FROM growth_enrollments e WHERE e.customer_id=growth_sequences.customer_id AND e.assistant_id=growth_sequences.assistant_id AND e.campaign_id=growth_sequences.campaign_id AND e.sequence_key=growth_sequences.sequence_key AND e.version=growth_sequences.version))))
      AND (?=1 OR NOT EXISTS(SELECT 1 FROM growth_enrollments e WHERE e.customer_id=growth_sequences.customer_id AND e.assistant_id=growth_sequences.assistant_id AND e.campaign_id=growth_sequences.campaign_id AND e.sequence_key=growth_sequences.sequence_key AND e.version=growth_sequences.version))
      AND NOT EXISTS(SELECT 1 FROM growth_deliveries d JOIN growth_enrollments e ON e.id=d.enrollment_id AND e.customer_id=d.customer_id AND e.assistant_id=d.assistant_id AND e.campaign_id=d.campaign_id WHERE e.customer_id=growth_sequences.customer_id AND e.assistant_id=growth_sequences.assistant_id AND e.campaign_id=growth_sequences.campaign_id AND e.sequence_key=growth_sequences.sequence_key AND e.version=growth_sequences.version AND d.status='processing')`).bind(seq.name,token,...scope,q.id,body.expectedToken,body.restart?1:0),
     ...(body.restart?[db.prepare(`DELETE FROM growth_enrollments WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND sequence_key=? AND version=? AND ${ownsEdit}`).bind(...key,...marker)]:[]),
     db.prepare(`DELETE FROM growth_steps WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND sequence_key=? AND version=? AND ${ownsEdit}`).bind(...key,...marker),
     ...seq.steps.map((st:any)=>db.prepare(`INSERT INTO growth_steps(id,customer_id,assistant_id,campaign_id,sequence_key,version,step_number,delay_seconds,content_id,audience,action_mode,action_keys_json) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE ${ownsEdit}`).bind(crypto.randomUUID(),...key,st.step,st.delaySeconds,st.contentId,st.audience,st.actionMode,JSON.stringify(st.actionKeys),...marker)),
     db.prepare(`UPDATE growth_campaign_settings SET auto_sequence_key=CASE WHEN ?=1 THEN ? WHEN auto_sequence_key=? AND auto_sequence_version=? THEN NULL ELSE auto_sequence_key END,auto_sequence_version=CASE WHEN ?=1 THEN ? WHEN auto_sequence_key=? AND auto_sequence_version=? THEN NULL ELSE auto_sequence_version END,updated_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND ${ownsEdit}`).bind(seq.automatic?1:0,q.sequence_key,q.sequence_key,q.version,seq.automatic?1:0,q.version,q.sequence_key,q.version,at,...scope,...marker),
     db.prepare(`INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,?,?,'growth_campaign',?,? WHERE ${ownsEdit}`).bind(crypto.randomUUID(),session.userId,scope[0],body.restart?"growth.sequence.reset":"growth.sequence.updated",scope[2],at,...marker)
    ]);
    return Number(result[0]?.meta.changes||0)?json({ok:true,id:q.id,version:q.version}):json({error:"growth_sequence_edit_requires_pause_or_reset"},409);
   }catch{return json({error:"growth_action_dependency_changed"},409)}
  }
  if(body?.action!=="cancel_enrollments"||body.confirmed!==true)return json({error:"invalid_growth_sequence_action"},400);
  const q=await db.prepare("SELECT sequence_key,version FROM growth_sequences WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?").bind(...scope,path[5]).first<any>();
  if(!q)return json({error:"growth_sequence_not_found"},404);
  // Owner must pause first; one transaction disables the automatic pointer,
  // cancels outstanding enrollments and suppresses unsent delivery records.
  const guard=`EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.customer_id=? AND g.assistant_id=? AND g.id=? AND g.status IN ('draft','paused'))
   AND NOT EXISTS(SELECT 1 FROM growth_deliveries d JOIN growth_enrollments e ON e.id=d.enrollment_id AND e.customer_id=d.customer_id AND e.assistant_id=d.assistant_id AND e.campaign_id=d.campaign_id
    WHERE e.customer_id=? AND e.assistant_id=? AND e.campaign_id=? AND e.sequence_key=? AND e.version=? AND d.status='processing')`;
  const args=[...scope,...scope,q.sequence_key,q.version];
  const result=await db.batch([
   db.prepare(`UPDATE growth_campaign_settings SET auto_sequence_key=NULL,auto_sequence_version=NULL,updated_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND auto_sequence_key=? AND auto_sequence_version=? AND ${guard}`).bind(now(),...scope,q.sequence_key,q.version,...args),
   db.prepare(`UPDATE growth_enrollments SET status='cancelled' WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND sequence_key=? AND version=? AND status IN ('active','paused') AND ${guard}`).bind(...scope,q.sequence_key,q.version,...args),
   db.prepare(`UPDATE growth_deliveries SET status='suppressed',last_error='sequence_cancelled',updated_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND status='scheduled' AND enrollment_id IN (SELECT id FROM growth_enrollments WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND sequence_key=? AND version=? AND status='cancelled') AND ${guard}`).bind(now(),...scope,...scope,q.sequence_key,q.version,...args)
  ]);
  return result.some(x=>Number(x.meta.changes||0)>0)?json({ok:true}):json({error:"growth_sequence_no_pending_work_or_campaign_not_paused"},409);
 }
 if(kind==="broadcasts"&&path.length===6&&request.method==="DELETE"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  if((await request.json<any>().catch(()=>null))?.confirmed!==true)return json({error:"growth_confirmation_required"},400);
  const result=await db.prepare(`DELETE FROM growth_broadcasts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND status IN ('draft','cancelled','completed','paused','scheduled','processing')
   AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.id=growth_broadcasts.campaign_id AND g.customer_id=growth_broadcasts.customer_id AND g.assistant_id=growth_broadcasts.assistant_id AND (g.status IN ('draft','paused') OR (g.status='active' AND (growth_broadcasts.status IN ('completed','cancelled') OR (growth_broadcasts.status IN ('draft','scheduled','paused') AND growth_broadcasts.expanded_at IS NULL AND growth_broadcasts.recipient_cursor IS NULL AND growth_broadcasts.audience_cutoff_at IS NULL)))))
   AND NOT EXISTS(SELECT 1 FROM growth_deliveries d WHERE d.broadcast_id=growth_broadcasts.id AND d.status='processing')`).bind(...scope,path[5]).run();
  return Number(result.meta.changes||0)?json({ok:true}):json({error:"growth_item_in_use_or_changed"},409);
 }
 if(kind==="sequences"&&path.length===5&&request.method==="PATCH"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  const body=await request.json<any>().catch(()=>null);
  if(body?.action!=="disable_automatic"||!validKey(body.expectedKey)||!Number.isSafeInteger(body.expectedVersion))return json({error:"invalid_growth_sequence_action"},400);
  const changed=await db.prepare("UPDATE growth_campaign_settings SET auto_sequence_key=NULL,auto_sequence_version=NULL,updated_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND auto_sequence_key=? AND auto_sequence_version=?").bind(now(),...scope,body.expectedKey,body.expectedVersion).run();
  return Number(changed.meta.changes||0)?json({ok:true}):json({error:"growth_configuration_changed_reload"},409);
 }
 if(kind==="broadcasts"&&path.length===6&&request.method==="PATCH"){
  const body=await request.json<any>().catch(()=>null);
  if(body?.action==="edit"){
   if(session.role!=="owner")return json({error:"owner_required"},403);
   if(!await growthEnabled(db,scope[0],scope[1]))return json({error:"growth_not_enabled"},403);
   const at=now();
   if(!validId(body.contentId)||!validAudience(body.audience)||!Number.isSafeInteger(body.dueAt)||body.dueAt<at-60||body.dueAt>at+365*86400||!Number.isSafeInteger(body.expectedDueAt)||!validId(body.expectedContentId)||!validAudience(body.expectedAudience)||typeof body.expectedActionKeys!=="string"||!["callback","deep_link"].includes(body.expectedActionMode))return json({error:"invalid_growth_broadcast"},400);
   let actions;try{actions=normalizeScheduledActions(body)}catch{return json({error:"growth_schedule_actions_invalid"},400)}
   if(!await scheduledActionsValid(db,scope,row.verified_bot_username,actions))return json({error:"growth_schedule_actions_invalid"},400);
   const result=await db.prepare(`UPDATE growth_broadcasts SET content_id=?,audience=?,due_at=?,action_mode=?,action_keys_json=?
    WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND status IN ('draft','scheduled','paused') AND expanded_at IS NULL AND recipient_cursor IS NULL AND audience_cutoff_at IS NULL
    AND due_at=? AND content_id=? AND audience=? AND action_mode=? AND action_keys_json=?
    AND NOT EXISTS(SELECT 1 FROM growth_deliveries d WHERE d.broadcast_id=growth_broadcasts.id)
    AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.customer_id=growth_broadcasts.customer_id AND g.assistant_id=growth_broadcasts.assistant_id AND g.id=growth_broadcasts.campaign_id AND g.status IN ('draft','paused','active'))
    AND EXISTS(SELECT 1 FROM growth_content co WHERE co.customer_id=growth_broadcasts.customer_id AND co.assistant_id=growth_broadcasts.assistant_id AND co.campaign_id=growth_broadcasts.campaign_id AND co.id=? AND co.studio_archived_at IS NULL AND (co.kind='text' OR co.source_bot_id=?))
    AND NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE NOT EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=growth_broadcasts.customer_id AND a.assistant_id=growth_broadcasts.assistant_id AND a.campaign_id=growth_broadcasts.campaign_id AND a.action_key=j.value))`).bind(body.contentId,body.audience,body.dueAt,actions.actionMode,JSON.stringify(actions.actionKeys),...scope,path[5],body.expectedDueAt,body.expectedContentId,body.expectedAudience,body.expectedActionMode,body.expectedActionKeys,body.contentId,row.verified_bot_id??"",JSON.stringify(actions.actionKeys)).run();
   return Number(result.meta.changes||0)?json({ok:true}):json({error:"growth_broadcast_started_or_changed"},409);
  }
  if(body?.action!=="cancel")return json({error:"invalid_growth_broadcast_action"},400);
  const result=await db.prepare("UPDATE growth_broadcasts SET status='cancelled' WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND status IN ('draft','scheduled','processing','paused')").bind(...scope,path[5]).run();
  return Number(result.meta.changes||0)?json({ok:true}):json({error:"growth_broadcast_not_cancellable"},409);
 }
 if(!await growthEnabled(db,scope[0],scope[1]))return json({error:"growth_not_enabled"},403);
 if(request.method!=="POST"||path.length!==5)return json({error:"method_not_allowed"},405);
 const body=await request.json<any>().catch(()=>null),at=now();
 const contentExists=async(id:string)=>Boolean(await db.prepare("SELECT id FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND studio_archived_at IS NULL AND (kind='text' OR source_bot_id=?)").bind(...scope,id,row.verified_bot_id??"").first());
 if(kind==="sequences"){
  let seq;try{seq=normalizeSequence(body)}catch{return json({error:"invalid_growth_sequence"},400)}
  if(!["draft","paused","active"].includes(row.status))return json({error:"growth_campaign_archived"},409);
  for(const s of seq.steps){if(!await contentExists(s.contentId))return json({error:"growth_content_not_found"},404);if(!await scheduledActionsValid(db,scope,row.verified_bot_username,s))return json({error:"growth_schedule_actions_invalid"},400)}
  const latest=await db.prepare("SELECT COALESCE(MAX(version),0) AS version FROM growth_sequences WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND sequence_key=?").bind(...scope,seq.key).first<any>();
  if(Number(latest?.version||0)>0&&body.createVersion!==true)return json({error:"growth_sequence_key_exists_edit_existing"},409);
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

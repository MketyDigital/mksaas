import {observeGrowthLifecycleSafely} from "./analytics-lifecycle.ts";
import { growthTelegramCall, type TelegramResult } from "./config.ts";
import { growthTelegramOutcome, refreshGrowthVipMembership, actionMarkup } from "./acquisition.ts";
import { growthDeliveryEligible, growthTelegramPayload, type GrowthAudience } from "./telegram.ts";
const seconds=()=>Math.floor(Date.now()/1000);
const DEFAULT_SENDS_PER_TICK=10,DEFAULT_BOT_PER_MINUTE=4,MAX_ATTEMPTS=4,LEASE=90,MEMBERSHIP_MAX_AGE=300;
const MAX_TUNABLE_BUDGET=20,MAX_TICK_WALL_MS=40_000;
export type GrowthDeliveryLimits={perBot:number;perTick:number};
function boundedLimit(value:unknown,fallback:number){
 const n=typeof value==='number'?value:typeof value==='string'&&/^[0-9]{1,2}$/.test(value)?Number(value):NaN;
 return Number.isSafeInteger(n)&&n>=1&&n<=MAX_TUNABLE_BUDGET?n:fallback;
}
/** Deployment-controlled only, absent/invalid values preserve the safe pilot defaults. */
export function growthDeliveryLimits(perBot?:unknown,perTick?:unknown):GrowthDeliveryLimits{
 return {perBot:boundedLimit(perBot,DEFAULT_BOT_PER_MINUTE),perTick:boundedLimit(perTick,DEFAULT_SENDS_PER_TICK)};
}
type Deps={analyticsEnabled?:boolean;getToken:(assistantId:string)=>Promise<string|null>;canDeliver:(customerId:string,assistantId:string,userId:string,chatId:string)=>Promise<boolean>;call?:typeof growthTelegramCall;now?:()=>number;limits?:GrowthDeliveryLimits};
const ACTIVE=`JOIN growth_campaigns g ON g.id=WORK.campaign_id AND g.customer_id=WORK.customer_id AND g.assistant_id=WORK.assistant_id AND g.status='active'
 JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.verified_at IS NOT NULL
 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
 JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
 JOIN feature_policy fp ON fp.customer_id=g.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
 JOIN customers c ON c.id=g.customer_id AND c.status='active' AND c.automation_paused=0
 JOIN assistants a ON a.id=g.assistant_id AND a.customer_id=g.customer_id AND a.status='active' AND a.automation_paused=0`;
const active=(alias:string)=>ACTIVE.replaceAll("WORK",alias);
const terminal="('sent','failed','suppressed','unknown')";
export function growthRetrySeconds(result:TelegramResult){return Math.max(5,Math.min(3600,Number(result.parameters?.retry_after)||30))}
export async function reserveGrowthSend(db:D1Database,botId:string,now:number,perBot=DEFAULT_BOT_PER_MINUTE):Promise<boolean>{
 const window=Math.floor(now/60)*60;
 const row=await db.prepare(`INSERT INTO growth_bot_send_budget(bot_id,window_start,sends,blocked_until) VALUES (?,?,1,0)
 ON CONFLICT(bot_id) DO UPDATE SET window_start=excluded.window_start,sends=CASE WHEN growth_bot_send_budget.window_start<excluded.window_start THEN 1 ELSE growth_bot_send_budget.sends+1 END
 WHERE growth_bot_send_budget.blocked_until<=? AND (growth_bot_send_budget.window_start<excluded.window_start OR (growth_bot_send_budget.window_start=excluded.window_start AND growth_bot_send_budget.sends<?))
 RETURNING bot_id`).bind(botId,window,now,boundedLimit(perBot,DEFAULT_BOT_PER_MINUTE)).first();
 return Boolean(row);
}
async function advanceSequences(db:D1Database,now:number){
 const rows=await db.prepare(`SELECT e.id,e.customer_id,e.assistant_id,e.campaign_id,e.next_step,n.delay_seconds AS next_delay
 FROM growth_enrollments e ${active("e")}
 JOIN growth_deliveries d ON d.enrollment_id=e.id AND d.customer_id=e.customer_id AND d.assistant_id=e.assistant_id AND d.campaign_id=e.campaign_id AND d.step_number=e.next_step AND d.status IN ${terminal}
 LEFT JOIN growth_steps n ON n.customer_id=e.customer_id AND n.assistant_id=e.assistant_id AND n.campaign_id=e.campaign_id AND n.sequence_key=e.sequence_key AND n.version=e.version AND n.step_number=e.next_step+1
 WHERE e.status='active' AND e.next_due_at<=? ORDER BY e.next_due_at,e.id LIMIT 20`).bind(now).all<any>();
 if(rows.results?.length)await db.batch(rows.results.map(r=>db.prepare("UPDATE growth_enrollments SET next_step=next_step+1,next_due_at=?,status=? WHERE id=? AND customer_id=? AND assistant_id=? AND campaign_id=? AND next_step=? AND status='active'").bind(now+Number(r.next_delay??0),r.next_delay==null?"completed":"active",r.id,r.customer_id,r.assistant_id,r.campaign_id,r.next_step)));
}
async function materializeSequences(db:D1Database,now:number){
 const rows=await db.prepare(`SELECT e.*,st.content_id,CASE WHEN e.sequence_key=s.auto_sequence_key AND e.version=s.auto_sequence_version THEN 'non_vip' ELSE st.audience END AS audience,st.action_mode,st.action_keys_json FROM growth_enrollments e ${active("e")}
 JOIN growth_steps st ON st.customer_id=e.customer_id AND st.assistant_id=e.assistant_id AND st.campaign_id=e.campaign_id AND st.sequence_key=e.sequence_key AND st.version=e.version AND st.step_number=e.next_step
 WHERE e.status='active' AND e.next_due_at<=?
 AND NOT EXISTS(SELECT 1 FROM growth_deliveries d WHERE d.enrollment_id=e.id AND d.step_number=e.next_step)
 ORDER BY e.next_due_at,e.id LIMIT 20`).bind(now).all<any>();
 if(rows.results?.length)await db.batch(rows.results.map(r=>db.prepare(`INSERT OR IGNORE INTO growth_deliveries(id,customer_id,assistant_id,campaign_id,contact_id,content_id,idempotency_key,due_at,created_at,updated_at,audience,enrollment_id,step_number,action_mode,action_keys_json)
 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(),r.customer_id,r.assistant_id,r.campaign_id,r.contact_id,r.content_id,"sequence:"+r.id+":"+r.next_step,r.next_due_at,now,now,r.audience,r.id,r.next_step,r.action_mode,r.action_keys_json)));
}
/** Bounded cursor, atomic insertion and cursor advance. Wait for previous batch. */
async function expandBroadcasts(db:D1Database,now:number){
 const rows=await db.prepare(`SELECT b.*,s.external_consent_enabled,s.consent_attested_at FROM growth_broadcasts b ${active("b")}
 WHERE b.status IN ('scheduled','processing') AND b.due_at<=? AND b.expanded_at IS NULL
 AND NOT EXISTS(SELECT 1 FROM growth_deliveries d WHERE d.broadcast_id=b.id AND d.status IN ('scheduled','processing'))
 ORDER BY b.due_at,b.id LIMIT 3`).bind(now).all<any>();
 for(const b of rows.results??[]){
  const cursor=String(b.recipient_cursor??""),cutoff=Number(b.audience_cutoff_at??now);
  const contacts=await db.prepare(`SELECT id,consent_state,reachability,private_chat_id FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id>? AND created_at<=?
 ORDER BY id LIMIT 20`).bind(b.customer_id,b.assistant_id,b.campaign_id,cursor,cutoff).all<any>();
  const list=contacts.results??[],last=list.length?String(list[list.length-1].id):cursor;
  await db.batch([
   ...list.filter(ct=>(ct.consent_state==="granted"||ct.consent_state==="unknown"&&Number(b.external_consent_enabled)===1&&b.consent_attested_at!=null)&&ct.reachability==="eligible"&&ct.private_chat_id).map(ct=>db.prepare(`INSERT OR IGNORE INTO growth_deliveries(id,customer_id,assistant_id,campaign_id,contact_id,content_id,idempotency_key,due_at,created_at,updated_at,audience,broadcast_id,action_mode,action_keys_json)
 SELECT ?,b.customer_id,b.assistant_id,b.campaign_id,?,b.content_id,?,?,?,?,b.audience,b.id,b.action_mode,b.action_keys_json FROM growth_broadcasts b
 WHERE b.id=? AND b.customer_id=? AND b.assistant_id=? AND b.campaign_id=? AND b.status IN ('scheduled','processing') AND b.expanded_at IS NULL AND COALESCE(b.recipient_cursor,'')=? AND b.due_at=? AND b.due_at<=?`)
    .bind(crypto.randomUUID(),ct.id,"broadcast:"+b.id+":"+ct.id,now,now,now,b.id,b.customer_id,b.assistant_id,b.campaign_id,cursor,b.due_at,now)),
   db.prepare(`UPDATE growth_broadcasts SET status='processing',recipient_cursor=?,audience_cutoff_at=COALESCE(audience_cutoff_at,?),expanded_at=?
    WHERE id=? AND customer_id=? AND assistant_id=? AND campaign_id=? AND status IN ('scheduled','processing') AND expanded_at IS NULL AND COALESCE(recipient_cursor,'')=? AND due_at=? AND due_at<=?`)
    .bind(last,cutoff,list.length<20?now:null,b.id,b.customer_id,b.assistant_id,b.campaign_id,cursor,b.due_at,now)
  ]);
 }
 const complete=await db.prepare(`SELECT b.id FROM growth_broadcasts b WHERE b.status='processing' AND b.expanded_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM growth_deliveries d WHERE d.broadcast_id=b.id AND d.status IN ('scheduled','processing')) LIMIT 20`).all<any>();
 if(complete.results?.length)await db.batch(complete.results.map(b=>db.prepare("UPDATE growth_broadcasts SET status='completed' WHERE id=? AND status='processing'").bind(b.id)));
}
async function loadDelivery(db:D1Database,id:string,analytics=false){
 return db.prepare(`SELECT d.*,${analytics?'fp.growth_analytics_enabled AS analytics_enabled,fp.growth_analytics_paused AS analytics_paused,':''}ct.first_name,ct.telegram_user_id,ct.private_chat_id,ct.reachability,ct.consent_state,ct.vip_membership,ct.vip_membership_at,ct.vip_event_id,
 g.vip_chat_id,s.verified_bot_id,s.verified_bot_username,s.external_consent_enabled,s.consent_attested_at,co.kind,co.text,co.telegram_file_id,co.entities_json,co.source_bot_id,co.studio_archived_at,
 CASE WHEN EXISTS(SELECT 1 FROM growth_enrollments e WHERE e.id=d.enrollment_id AND e.customer_id=d.customer_id AND e.assistant_id=d.assistant_id AND e.campaign_id=d.campaign_id AND e.sequence_key=s.auto_sequence_key AND e.version=s.auto_sequence_version) THEN 1 ELSE 0 END AS automatic_conversion,
 CASE WHEN EXISTS(SELECT 1 FROM growth_vip_entitlements v WHERE v.customer_id=d.customer_id AND v.assistant_id=d.assistant_id AND v.campaign_id=d.campaign_id AND v.contact_id=d.contact_id AND v.status='granted') THEN 'granted'
 WHEN EXISTS(SELECT 1 FROM growth_vip_entitlements v WHERE v.customer_id=d.customer_id AND v.assistant_id=d.assistant_id AND v.campaign_id=d.campaign_id AND v.contact_id=d.contact_id AND v.status='pending') OR EXISTS(SELECT 1 FROM growth_vip_applications app WHERE app.customer_id=d.customer_id AND app.assistant_id=d.assistant_id AND app.campaign_id=d.campaign_id AND app.contact_id=d.contact_id AND app.status IN ('capturing','evidence_ready','review')) THEN 'pending' ELSE 'none' END AS verification
 FROM growth_deliveries d ${active("d")}
 JOIN growth_contacts ct ON ct.customer_id=d.customer_id AND ct.assistant_id=d.assistant_id AND ct.campaign_id=d.campaign_id AND ct.id=d.contact_id
 JOIN growth_content co ON co.customer_id=d.customer_id AND co.assistant_id=d.assistant_id AND co.campaign_id=d.campaign_id AND co.id=d.content_id
 WHERE d.id=? AND (d.broadcast_id IS NULL OR EXISTS(SELECT 1 FROM growth_broadcasts b WHERE b.id=d.broadcast_id AND b.customer_id=d.customer_id AND b.assistant_id=d.assistant_id AND b.campaign_id=d.campaign_id AND b.status IN ('scheduled','processing')))
 AND (d.enrollment_id IS NULL OR EXISTS(SELECT 1 FROM growth_enrollments e WHERE e.id=d.enrollment_id AND e.customer_id=d.customer_id AND e.assistant_id=d.assistant_id AND e.campaign_id=d.campaign_id AND e.status='active' AND e.next_step=d.step_number)) LIMIT 1`).bind(id).first<any>();
}
async function finish(db:D1Database,row:any,at:number,status:string,error:string|null,messageId:string|null=null,dueAt=at){
 const result=await db.prepare("UPDATE growth_deliveries SET status=?,last_error=?,telegram_message_id=?,due_at=?,claimed_at=NULL,updated_at=? WHERE id=? AND customer_id=? AND assistant_id=? AND status='processing' AND claimed_at=?")
 .bind(status,error,messageId,dueAt,at,row.id,row.customer_id,row.assistant_id,row.claimed_at).run();
 if(Number(result.meta.changes||0)&&Number(row.analytics_enabled)===1&&Number(row.analytics_paused)===0){const kind=status==='sent'?'delivery_sent':status==='failed'?'delivery_failed':status==='unknown'?'delivery_unknown':status==='suppressed'?'delivery_suppressed':null;if(kind)await observeGrowthLifecycleSafely(db,row,kind,row.id,at,row.broadcast_id?'broadcast':'sequence');}
}
function audienceOf(row:any):GrowthAudience{return Number(row.automatic_conversion)===1?"non_vip":row.audience as GrowthAudience}
function upstreamQualified(row:any){return Number(row.external_consent_enabled)===1&&row.consent_attested_at!=null}
function eligible(row:any){
 return growthDeliveryEligible({campaignActive:true,paused:false,consent:row.consent_state,upstreamQualified:upstreamQualified(row),reachability:row.reachability,privateChatId:row.private_chat_id,vipMembership:row.vip_membership,verification:row.verification,audience:audienceOf(row)});
}
// Keep separate broadcasts independent of automatic conversion sequences.
async function finishIfConverted(db:D1Database,row:any,at:number){
 if(Number(row.automatic_conversion)!==1||!row.enrollment_id||!(row.vip_membership==="joined"||row.verification==="granted"))return false;
 await finish(db,row,at,"suppressed","vip_converted");
 await db.prepare("UPDATE growth_enrollments SET status='converted' WHERE id=? AND customer_id=? AND assistant_id=? AND campaign_id=? AND contact_id=? AND status='active' AND next_step=?").bind(row.enrollment_id,row.customer_id,row.assistant_id,row.campaign_id,row.contact_id,row.step_number).run();
 return true;
}
type DeliveryTickBudget={reserved:number;exhausted:boolean;limit:number};
async function sendOne(db:D1Database,id:string,deps:Deps,tickBudget:DeliveryTickBudget):Promise<boolean>{
 const clock=deps.now??seconds,call=deps.call??growthTelegramCall,at=clock();
 let row=await loadDelivery(db,id,deps.analyticsEnabled===true);if(!row||row.status!=="scheduled"||row.due_at>at)return false;
 const claimed=await db.prepare("UPDATE growth_deliveries SET status='processing',claimed_at=?,updated_at=? WHERE id=? AND status='scheduled' AND due_at<=? RETURNING claimed_at").bind(at,at,id,at).first<any>();
 if(!claimed)return false;row={...row,...claimed};
 if(await finishIfConverted(db,row,clock()))return true;
 if(row.studio_archived_at!=null){await finish(db,row,clock(),"suppressed","studio_source_unavailable");return true}
 if(row.kind!=="text"&&row.source_bot_id!==row.verified_bot_id){await finish(db,row,clock(),"failed","media_bot_changed");return true}
 const preflightError=row.consent_state==="withdrawn"?"recipient_opted_out":row.consent_state!=="granted"&&!upstreamQualified(row)?"recipient_not_qualified":row.reachability!=="eligible"||!row.private_chat_id?"recipient_private_access_unavailable":audienceOf(row)!=="all"&&row.verification==="pending"?"vip_verification_pending":audienceOf(row)==="non_vip"&&row.verification==="granted"?"vip_member_excluded":null;
 if(preflightError){await finish(db,row,clock(),"suppressed",preflightError);return true}
 const token=await deps.getToken(row.assistant_id);
 if(!token){await finish(db,row,clock(),"failed","bot_token_unavailable");return true}
 if(audienceOf(row)!=="all"&&(row.vip_membership==="unknown"||Number(row.vip_membership_at||0)<at-MEMBERSHIP_MAX_AGE)){
  const check=await refreshGrowthVipMembership(db,row,token,call,clock);
  if(check.membership==="unknown"){
   // A membership read has no send side effect. Retry it within the existing attempt budget.
   const attempt=await db.prepare("UPDATE growth_deliveries SET attempts=attempts+1 WHERE id=? AND status='processing' AND claimed_at=? AND attempts<? RETURNING attempts").bind(id,row.claimed_at,MAX_ATTEMPTS).first<any>();
   const retry=Boolean(attempt&&Number(attempt.attempts)<MAX_ATTEMPTS),retryAt=clock()+check.retrySeconds;
   if(check.error==="vip_membership_rate_limited"){
    tickBudget.exhausted=true;
    await db.prepare("INSERT INTO growth_bot_send_budget(bot_id,window_start,sends,blocked_until) VALUES (?,?,0,?) ON CONFLICT(bot_id) DO UPDATE SET blocked_until=MAX(blocked_until,excluded.blocked_until)").bind(row.verified_bot_id,Math.floor(clock()/60)*60,retryAt).run();
   }
   await finish(db,row,clock(),retry?"scheduled":"suppressed",check.error,null,retry?retryAt:clock());return true;
  }
 }
 const fresh=await loadDelivery(db,id,deps.analyticsEnabled===true);
 if(!fresh||fresh.status!=="processing"||fresh.claimed_at!==claimed.claimed_at||fresh.verified_bot_id!==row.verified_bot_id||fresh.private_chat_id!==row.private_chat_id){await finish(db,row,clock(),"suppressed","campaign_or_delivery_changed");return true}
 row=fresh;
 if(row.studio_archived_at!=null){await finish(db,row,clock(),"suppressed","studio_source_unavailable");return true}
 if(await finishIfConverted(db,row,clock()))return true;
 if(!eligible(row)){
  const reason=audienceOf(row)!=="all"&&row.verification==="pending"?"vip_verification_pending":row.consent_state==="withdrawn"?"recipient_opted_out":row.consent_state!=="granted"&&!upstreamQualified(row)?"recipient_not_qualified":row.reachability!=="eligible"||!row.private_chat_id?"recipient_private_access_unavailable":audienceOf(row)==="non_vip"&&(row.vip_membership==="joined"||row.verification==="granted")?"vip_member_excluded":audienceOf(row)==="vip"&&row.vip_membership!=="joined"?"non_vip_member_excluded":"recipient_or_automation_ineligible";
  await finish(db,row,clock(),"suppressed",reason);return true;
 }
 if(!await deps.canDeliver(row.customer_id,row.assistant_id,row.telegram_user_id,row.private_chat_id)){
  await finish(db,row,clock(),"suppressed","recipient_automation_restricted");return true;
 }
 if(!await reserveGrowthSend(db,row.verified_bot_id,clock(),tickBudget.limit)){
  tickBudget.exhausted=true;
  await finish(db,row,clock(),"scheduled","growth_rate_budget",null,clock()+60);return false;
 }
 tickBudget.reserved++;
 if(tickBudget.reserved>=tickBudget.limit)tickBudget.exhausted=true;
 let payload;try{payload=growthTelegramPayload(String(row.private_chat_id),{kind:row.kind,text:row.text,fileId:row.telegram_file_id??undefined,entities:JSON.parse(row.entities_json||"[]")},await actionMarkup(db,{...row,welcome_mode:row.action_mode,welcome_action_keys_json:row.action_keys_json}),row.first_name??null)}
 catch{await finish(db,row,clock(),"failed","invalid_content");return true}
 const increment=await db.prepare("UPDATE growth_deliveries SET attempts=attempts+1 WHERE id=? AND status='processing' AND claimed_at=? AND attempts<? RETURNING attempts").bind(id,row.claimed_at,MAX_ATTEMPTS).first<any>();
 if(!increment){await finish(db,row,clock(),"failed","attempt_limit");return true}
 // Last read after asynchronous payload preparation and budget reservation. A concurrent pause,
 // opt-out, VIP conversion or transport change must not proceed on the earlier snapshot.
 const final=await loadDelivery(db,id,deps.analyticsEnabled===true);
 if(final&&final.status==="processing"&&final.claimed_at===row.claimed_at&&await finishIfConverted(db,final,clock()))return true;
 if(!final||final.status!=="processing"||final.claimed_at!==row.claimed_at||final.verified_bot_id!==row.verified_bot_id||final.private_chat_id!==row.private_chat_id||!eligible(final)){
  await finish(db,row,clock(),"suppressed","recipient_or_campaign_changed");return true;
 }
 if(final.studio_archived_at!=null){await finish(db,row,clock(),"suppressed","studio_source_unavailable");return true}
 if(final.kind!==row.kind||final.text!==row.text||final.telegram_file_id!==row.telegram_file_id||final.entities_json!==row.entities_json||final.source_bot_id!==row.source_bot_id){await finish(db,row,clock(),"scheduled","studio_content_changed",null,clock()+60);return true}
 const response=await call(token,payload.method,payload.body),outcome=growthTelegramOutcome(response),done=clock();
 if(outcome==="sent")await finish(db,row,done,"sent",null,response.result?.message_id==null?null:String(response.result.message_id));
 else if(outcome==="retry"){
  tickBudget.exhausted=true;
  const retryAt=done+growthRetrySeconds(response);
  await db.prepare("UPDATE growth_bot_send_budget SET blocked_until=MAX(blocked_until,?) WHERE bot_id=?").bind(retryAt,row.verified_bot_id).run();
  await finish(db,row,done,Number(increment.attempts)<MAX_ATTEMPTS?"scheduled":"failed","telegram_rate_limited",null,retryAt);
 }else{
  if(response.error_code===403)await db.prepare("UPDATE growth_contacts SET reachability='blocked',updated_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?").bind(done,row.customer_id,row.assistant_id,row.campaign_id,row.contact_id).run();
  await finish(db,row,done,outcome==="unknown"?"unknown":"failed",outcome==="unknown"?"delivery_outcome_unknown":"telegram_delivery_failed");
 }
 return true;
}
export async function processGrowthDeliveries(db:D1Database,deps:Deps){
 const started=Date.now(),limits=growthDeliveryLimits(deps.limits?.perBot,deps.limits?.perTick);
 const now=(deps.now??seconds)();
 // A previous request may have succeeded before a crash. Do not resend.
 await db.prepare("UPDATE growth_deliveries SET status='unknown',last_error='delivery_lease_expired',claimed_at=NULL,updated_at=? WHERE id IN (SELECT id FROM growth_deliveries WHERE status='processing' AND claimed_at<=? ORDER BY claimed_at,id LIMIT 20) AND status='processing'").bind(now,now-LEASE).run();
 await advanceSequences(db,now);
 await materializeSequences(db,now);
 await expandBroadcasts(db,now);
 // Rotate among due campaigns rather than filling the entire candidate window with one bot.
 const cursor=await db.prepare("SELECT last_campaign_id FROM growth_scheduler_cursor WHERE name='delivery'").first<{last_campaign_id:string}>();
 const selectCampaigns=(after:string,limit:number)=>db.prepare(`SELECT g.id,g.customer_id,g.assistant_id,s.verified_bot_id,COALESCE(b.sends,0) AS window_sends,b.window_start
 FROM growth_campaigns g
 JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.verified_at IS NOT NULL
 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
 JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
 JOIN feature_policy fp ON fp.customer_id=g.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
 JOIN customers c ON c.id=g.customer_id AND c.status='active' AND c.automation_paused=0
 JOIN assistants a ON a.id=g.assistant_id AND a.customer_id=g.customer_id AND a.status='active' AND a.automation_paused=0
 LEFT JOIN growth_bot_send_budget b ON b.bot_id=s.verified_bot_id
 WHERE g.status='active' AND g.id>?
 AND (b.bot_id IS NULL OR (b.blocked_until<=? AND (b.window_start<? OR b.sends<?)))
 AND EXISTS(SELECT 1 FROM growth_deliveries d WHERE d.customer_id=g.customer_id AND d.assistant_id=g.assistant_id AND d.campaign_id=g.id AND d.status='scheduled' AND d.due_at<=?
 AND (d.broadcast_id IS NULL OR EXISTS(SELECT 1 FROM growth_broadcasts br WHERE br.id=d.broadcast_id AND br.status IN ('scheduled','processing')))
 AND (d.enrollment_id IS NULL OR EXISTS(SELECT 1 FROM growth_enrollments e WHERE e.id=d.enrollment_id AND e.status='active' AND e.next_step=d.step_number)))
 ORDER BY g.id LIMIT ?`).bind(after,now,Math.floor(now/60)*60,limits.perBot,now,limit).all<any>();
 const after=cursor?.last_campaign_id??"";
 const first=await selectCampaigns(after,20),campaigns=first.results??[];
 if(after&&campaigns.length<20){
  const wrapped=await selectCampaigns("",20-campaigns.length);
  for(const c of wrapped.results??[])if(c.id<=after)campaigns.push(c);
 }
 let processed=0,lastVisited:string|null=null;
 const perBot=new Map<string,DeliveryTickBudget>();
 for(const campaign of campaigns){
  if(processed>=limits.perTick||Date.now()-started>=MAX_TICK_WALL_MS)break;
  lastVisited=String(campaign.id);
  const bot=String(campaign.verified_bot_id);
  let budget=perBot.get(bot);
  if(!budget){budget={reserved:Number(campaign.window_start)===Math.floor(now/60)*60?Number(campaign.window_sends):0,exhausted:false,limit:limits.perBot};perBot.set(bot,budget)}
  if(budget.exhausted||budget.reserved>=budget.limit)continue;
  const rows=await db.prepare(`SELECT d.id FROM growth_deliveries d
   WHERE d.customer_id=? AND d.assistant_id=? AND d.campaign_id=? AND d.status='scheduled' AND d.due_at<=?
   AND (d.broadcast_id IS NULL OR EXISTS(SELECT 1 FROM growth_broadcasts br WHERE br.id=d.broadcast_id AND br.status IN ('scheduled','processing')))
   AND (d.enrollment_id IS NULL OR EXISTS(SELECT 1 FROM growth_enrollments e WHERE e.id=d.enrollment_id AND e.status='active' AND e.next_step=d.step_number))
   ORDER BY d.due_at,d.id LIMIT ?`).bind(campaign.customer_id,campaign.assistant_id,campaign.id,now,Math.min(limits.perTick-processed,budget.limit-budget.reserved)).all<any>();
  for(const row of rows.results??[]){
   if(processed>=limits.perTick||budget.exhausted||budget.reserved>=budget.limit||Date.now()-started>=MAX_TICK_WALL_MS)break;
   if(await sendOne(db,row.id,deps,budget).catch(()=>false))processed++;
  }
 }
 if(lastVisited!==null)await db.prepare("INSERT INTO growth_scheduler_cursor(name,last_campaign_id) VALUES ('delivery',?) ON CONFLICT(name) DO UPDATE SET last_campaign_id=excluded.last_campaign_id").bind(lastVisited).run();
 await db.prepare("UPDATE growth_deliveries SET status='suppressed',last_error='broadcast_cancelled',updated_at=? WHERE id IN (SELECT d.id FROM growth_deliveries d JOIN growth_broadcasts b ON b.id=d.broadcast_id WHERE d.status='scheduled' AND b.status='cancelled' LIMIT 20) AND status='scheduled'").bind(now).run();
}

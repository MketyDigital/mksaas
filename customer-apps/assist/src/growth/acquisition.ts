import { growthEnabled } from "./policy.ts";
import { growthTelegramCall, type TelegramResult } from "./config.ts";
import { isVipTemplateWelcome, growthDirectResourceUrl, growthActionMarkup, growthTelegramPayload, welcomeWindowOpen, type GrowthMode } from "./telegram.ts";

const seconds=()=>Math.floor(Date.now()/1000);
const validUser=(value:unknown)=>/^\d{1,20}$/.test(String(value??""));
const validChannel=(value:unknown)=>/^-100\d{1,16}$/.test(String(value??""));
type Dependencies={getToken:(assistantId:string)=>Promise<string|null>;call?:typeof growthTelegramCall;now?:()=>number};
const MAX_WELCOME_ATTEMPTS=2,MAX_APPROVAL_ATTEMPTS=5;
export const GROWTH_JOIN_LEASE_SECONDS=60;

export function telegramMembership(member:any):"joined"|"left"|"unknown"{
 if(["creator","administrator","member"].includes(member?.status)||member?.status==="restricted"&&member.is_member===true)return "joined";
 if(["left","kicked"].includes(member?.status)||member?.status==="restricted"&&member.is_member===false)return "left";
 return "unknown";
}
/** Membership lookup is read-only at Telegram; cache only confirmed results.
 * Preserve newer webhook events and require the same verified bot/channel at write time.
 */
export async function refreshGrowthVipMembership(db:D1Database,row:any,token:string,call:typeof growthTelegramCall=growthTelegramCall,clock=seconds){
 const at=clock(),userId=Number(row.telegram_user_id);
 if(!Number.isSafeInteger(userId)||userId<=0)return {membership:"unknown" as const,error:"vip_membership_invalid_user",retrySeconds:60};
 const result=await call(token,"getChatMember",{chat_id:row.vip_chat_id,user_id:userId});
 const membership=result.ok?telegramMembership(result.result):"unknown";
 if(membership==="unknown"){
  const error=result.error_code===429?"vip_membership_rate_limited":result.error_code===400||result.error_code===403?"vip_membership_bot_or_channel_unavailable":"vip_membership_unconfirmed";
  return {membership,error,retrySeconds:Math.max(60,Math.min(3600,Number(result.parameters?.retry_after)||60))};
 }
 await db.prepare(`UPDATE growth_contacts SET vip_membership=?,vip_membership_at=?,updated_at=?
  WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND vip_membership_at=? AND vip_event_id=? AND vip_membership_at<=?
  AND EXISTS(SELECT 1 FROM growth_campaigns g JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id
   JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
   WHERE g.customer_id=growth_contacts.customer_id AND g.assistant_id=growth_contacts.assistant_id AND g.id=growth_contacts.campaign_id AND g.vip_chat_id=? AND s.verified_bot_id=? AND s.verified_at IS NOT NULL AND g.status IN ('active','paused','draft'))`)
  .bind(membership==="left"?"not_member":membership,at,clock(),row.customer_id,row.assistant_id,row.campaign_id,row.contact_id,Number(row.vip_membership_at||0),Number(row.vip_event_id||0),at,row.vip_chat_id,row.verified_bot_id).run();
 return {membership,error:null,retrySeconds:0};
}
export function growthTelegramOutcome(response:TelegramResult):"sent"|"retry"|"failed"|"unknown"{
 if(response.ok)return "sent";
 if(response.transportUnknown||!response.error_code||response.error_code>=500)return "unknown";
 if(response.error_code===429)return "retry";
 return "failed";
}
function retryDelay(response:TelegramResult){return Math.min(300,Math.max(1,Number(response.parameters?.retry_after)||15))}

export const ACTIVE_CAMPAIGN_SQL=`SELECT g.*,s.verified_bot_username,s.verified_bot_id,s.welcome_content_id,s.welcome_mode,s.welcome_action_keys_json,s.fallback_text,s.general_link_bot_id,s.general_link_verified_at,s.external_consent_enabled,s.consent_attested_at,EXISTS(SELECT 1 FROM growth_actions menu JOIN json_each(CASE WHEN json_valid(s.welcome_action_keys_json) THEN s.welcome_action_keys_json ELSE '[]' END) selected ON selected.value=menu.action_key WHERE menu.customer_id=g.customer_id AND menu.assistant_id=g.assistant_id AND menu.campaign_id=g.id AND menu.kind='menu') AS welcome_has_menu
 FROM growth_campaigns g
 JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id
 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
 JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
 JOIN feature_policy fp ON fp.customer_id=g.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
 JOIN assistants a ON a.id=g.assistant_id AND a.customer_id=g.customer_id AND a.status='active' AND a.automation_paused=0
 JOIN customers c ON c.id=g.customer_id AND c.status='active' AND c.automation_paused=0
 WHERE g.status='active' AND s.verified_at IS NOT NULL`;

/** A dedicated bot-created invite is an acquisition correlation, not consent by itself.
 * The owner must attest affirmative upstream consent, document the source and control link distribution.
 * A redacted or unknown invite cannot auto-grant; Telegram cannot distinguish forwarding of the exact dedicated link.
 */
export function externalConsentForJoin(row:any,request:any):string|null{
 const link=request?.invite_link;
 if(Number(row.external_consent_enabled)!==1||!row.consent_attested_at||!row.general_link_verified_at||
   row.general_link_bot_id!==row.verified_bot_id||!row.consent_source||
   link?.creates_join_request!==true||String(link.creator?.id??"")!==String(row.verified_bot_id)||
   link.invite_link!==row.general_invite_url)return null;
 return String(row.consent_source).slice(0,500);
}
/** Private join-request permission is never copied into a durable chat ID. */
export async function ingestGrowthJoin(db:D1Database,customerId:string,assistantId:string,update:any,deps:Dependencies):Promise<boolean>{
 const request=update.chat_join_request,eventId=String(update.update_id??"");
 if(!request||request.chat?.type!=="channel"||!validChannel(request.chat.id)||!validUser(request.from?.id)||
   !validUser(request.user_chat_id)||request.from?.is_bot||!/^\d{1,20}$/.test(eventId)||!Number.isSafeInteger(request.date)||request.date<0)return false;
 const now=(deps.now??seconds)();
 if(request.date>now+60)return false;
 const row=await db.prepare(ACTIVE_CAMPAIGN_SQL+" AND g.customer_id=? AND g.assistant_id=? AND g.general_chat_id=? AND g.auto_approve=1 LIMIT 1")
  .bind(customerId,assistantId,String(request.chat.id)).first<any>();
 if(!row)return false; // VIP never approved by the acquisition engine.
 const contactId=crypto.randomUUID(),joinId=crypto.randomUUID(),userId=String(request.from.id),requestedAt=Number(request.date),event=Number(eventId);
 if(!Number.isSafeInteger(event))return false;
 const externalConsent=externalConsentForJoin(row,request);
 await db.batch([
  db.prepare(`INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,first_name,general_membership,reachability,general_membership_at,general_event_id,created_at,updated_at,consent_state,consent_source,consent_at)
   VALUES (?,?,?,?,?,?,'requested','temporary',?,?,?,?,?,?,?)
   ON CONFLICT(customer_id,assistant_id,campaign_id,telegram_user_id) DO UPDATE SET
   first_name=excluded.first_name,
   general_membership=CASE WHEN growth_contacts.general_membership='joined' THEN 'joined' ELSE 'requested' END,
   general_membership_at=excluded.general_membership_at,general_event_id=excluded.general_event_id,
   reachability=CASE WHEN growth_contacts.reachability='unknown' THEN 'temporary' ELSE growth_contacts.reachability END,
   consent_state=CASE WHEN growth_contacts.consent_state='unknown' AND excluded.consent_state='granted' THEN 'granted' ELSE growth_contacts.consent_state END,
   consent_source=CASE WHEN growth_contacts.consent_state='unknown' AND excluded.consent_state='granted' THEN excluded.consent_source ELSE growth_contacts.consent_source END,
   consent_at=CASE WHEN growth_contacts.consent_state='unknown' AND excluded.consent_state='granted' THEN excluded.consent_at ELSE growth_contacts.consent_at END,
   updated_at=excluded.updated_at
   WHERE growth_contacts.general_membership_at<excluded.general_membership_at OR
    (growth_contacts.general_membership_at=excluded.general_membership_at AND growth_contacts.general_event_id<excluded.general_event_id)`)
   .bind(contactId,customerId,assistantId,row.id,userId,String(request.from.first_name??"").slice(0,120),requestedAt,event,now,now,externalConsent?'granted':'unknown',externalConsent,externalConsent?now:null),
  db.prepare(`INSERT OR IGNORE INTO growth_join_requests(id,customer_id,assistant_id,campaign_id,contact_id,telegram_update_id,chat_id,temporary_chat_id,requested_at,retry_at)
   SELECT ?,g.customer_id,g.assistant_id,g.campaign_id,g.id,?,?,?,?,? FROM growth_contacts g
   WHERE g.customer_id=? AND g.assistant_id=? AND g.campaign_id=? AND g.telegram_user_id=?`)
   .bind(joinId,eventId,String(request.chat.id),String(request.user_chat_id),requestedAt,now,customerId,assistantId,row.id,userId)
 ]);
 const persisted=await db.prepare("SELECT id FROM growth_join_requests WHERE customer_id=? AND assistant_id=? AND telegram_update_id=?").bind(customerId,assistantId,eventId).first<any>();
 if(persisted&&row.acquisition_mode==="bot_first"){
  await db.prepare("UPDATE growth_join_requests SET welcome_status='skipped' WHERE id=? AND customer_id=? AND assistant_id=? AND welcome_status='pending' AND EXISTS(SELECT 1 FROM growth_start_events st WHERE st.customer_id=growth_join_requests.customer_id AND st.assistant_id=growth_join_requests.assistant_id AND st.campaign_id=growth_join_requests.campaign_id AND st.contact_id=growth_join_requests.contact_id AND st.welcome_status IN ('sent','processing','unknown'))").bind(persisted.id,customerId,assistantId).run();
 }
 if(persisted)await processGrowthJoin(db,customerId,assistantId,String(persisted.id),deps);
 return true;
}

async function loadJoin(db:D1Database,customerId:string,assistantId:string,joinId:string){
 return db.prepare(`SELECT j.*,ct.first_name,ct.telegram_user_id,ct.private_chat_id,ct.reachability,ct.consent_state,
 g.welcome_content_id,g.welcome_mode,g.welcome_action_keys_json,g.welcome_has_menu,g.fallback_text,g.verified_bot_username,g.verified_bot_id,g.vip_chat_id,
 gc.kind AS content_kind,gc.text AS content_text,gc.telegram_file_id,gc.entities_json
 FROM growth_join_requests j
 JOIN growth_contacts ct ON ct.customer_id=j.customer_id AND ct.assistant_id=j.assistant_id AND ct.campaign_id=j.campaign_id AND ct.id=j.contact_id
 JOIN (${ACTIVE_CAMPAIGN_SQL}) g ON g.id=j.campaign_id AND g.customer_id=j.customer_id AND g.assistant_id=j.assistant_id AND g.general_chat_id=j.chat_id AND g.auto_approve=1
 LEFT JOIN growth_content gc ON gc.id=g.welcome_content_id AND gc.customer_id=j.customer_id AND gc.assistant_id=j.assistant_id AND gc.campaign_id=j.campaign_id AND gc.studio_archived_at IS NULL AND (gc.kind='text' OR gc.source_bot_id=g.verified_bot_id)
 WHERE j.customer_id=? AND j.assistant_id=? AND j.id=? LIMIT 1`).bind(customerId,assistantId,joinId).first<any>();
}

/** Resolve membership only for campaigns that explicitly enable VIP menu hiding. */
export async function growthVipMenuMembership(db:D1Database,row:any,userId:string,token:string,call:typeof growthTelegramCall=growthTelegramCall):Promise<"joined"|"left"|"unknown"|null>{
 if(!isVipTemplateWelcome(row))return null;
 const key=JSON.parse(row.welcome_action_keys_json)[0],campaignId=row.campaign_id||row.id;
 const setting=await db.prepare("SELECT config_json FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_key=? AND kind='menu'").bind(row.customer_id,row.assistant_id,campaignId,key).first<any>();
 if(!setting||JSON.parse(setting.config_json||"{}").hideForVipMembers!==true)return null;
 const contact=await db.prepare("SELECT id AS contact_id,telegram_user_id,vip_membership,vip_membership_at,vip_event_id FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND telegram_user_id=?").bind(row.customer_id,row.assistant_id,campaignId,userId).first<any>();
 if(!contact)return "unknown";
 const lookup=await refreshGrowthVipMembership(db,{...row,...contact,campaign_id:campaignId},token,call);
 const latest=await db.prepare("SELECT vip_membership FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?").bind(row.customer_id,row.assistant_id,campaignId,contact.contact_id).first<any>();
 if(latest?.vip_membership==="joined")return "joined";
 if(lookup.membership==="unknown")return "unknown";
 return latest?.vip_membership==="not_member"||latest?.vip_membership==="left"?"left":lookup.membership;
}

export async function actionMarkup(db:D1Database,row:any,onboarding=false,membership?:"joined"|"left"|"unknown"|null){
 let keys:string[]=[];try{keys=JSON.parse(row.welcome_action_keys_json||"[]")}catch{}
 if(!Array.isArray(keys)||keys.length>8)throw new Error("invalid_growth_actions");
 if(!keys.length)return undefined;
 const rows=await db.prepare(`SELECT action_key,label,kind,config_json FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_key IN (${keys.map(()=>"?").join(",")})`)
  .bind(row.customer_id,row.assistant_id,row.campaign_id,...keys).all<any>();
 const actions=keys.map(key=>{const action=rows.results?.find(a=>a.action_key===key);if(!action)throw new Error("growth_action_missing");let url: string|undefined; if(action.kind==="url"&&!onboarding){try{url=String(JSON.parse(action.config_json||"{}").url||"")||undefined}catch{}} return {key,label:String(action.label),url,directResourceUrl:growthDirectResourceUrl(action)}});
 const visible=membership==="joined"&&isVipTemplateWelcome(row)?actions.filter(a=>!a.key.startsWith("tplvip_")):actions;
 return visible.length?growthActionMarkup(onboarding?"deep_link":row.welcome_mode as GrowthMode,row.verified_bot_username,visible):undefined;
}

export function growthWelcomeChannelMarkup(row:any,markup:any,insideMenu=false){
 if(isVipTemplateWelcome(row)||(!insideMenu&&Number(row.welcome_has_menu)===1))return markup;
 const id=String(row.campaign_id||row.id||""),username=String(row.verified_bot_username||"");
 if(!/^[A-Za-z0-9_-]{1,48}$/.test(id)||!/^[A-Za-z0-9_]{5,32}$/.test(username))return markup;
 if(markup?.keyboard)return {...markup,keyboard:[...markup.keyboard,[{text:"Join Free Channel"}]]};
 return {...markup,inline_keyboard:[...(markup?.inline_keyboard||[]),[{text:"Join Free Channel",url:"https://t.me/"+username+"?start=gf_"+id}]]};
}

async function finishWelcome(db:D1Database,row:any,status:string,now:number,error:string|null,messageId:string|null=null,retryAt=now){
 await db.prepare(`UPDATE growth_join_requests SET welcome_status=?,welcome_message_id=?,last_error=?,claimed_at=NULL,retry_at=?
  WHERE customer_id=? AND assistant_id=? AND id=? AND welcome_status='processing' AND claimed_at=?`)
  .bind(status,messageId,error,retryAt,row.customer_id,row.assistant_id,row.id,row.claimed_at).run();
}
async function approveConfirmed(db:D1Database,row:any,now:number){
 await db.batch([
  db.prepare(`UPDATE growth_join_requests SET approval_status='approved',claimed_at=NULL,retry_at=NULL,last_error=NULL
   WHERE customer_id=? AND assistant_id=? AND id=? AND approval_status='processing' AND claimed_at=?`)
   .bind(row.customer_id,row.assistant_id,row.id,row.claimed_at),
  db.prepare(`UPDATE growth_contacts SET general_membership='joined',general_membership_at=?,updated_at=?
   WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND general_membership_at<=?
   AND EXISTS(SELECT 1 FROM growth_join_requests j WHERE j.id=? AND j.customer_id=? AND j.assistant_id=? AND j.approval_status='approved')`)
   .bind(now,now,row.customer_id,row.assistant_id,row.campaign_id,row.contact_id,now,row.id,row.customer_id,row.assistant_id)
 ]);
}
async function finishApproval(db:D1Database,row:any,status:string,retryAt:number|null,error:string){
 await db.prepare(`UPDATE growth_join_requests SET approval_status=?,claimed_at=NULL,retry_at=?,last_error=?
 WHERE customer_id=? AND assistant_id=? AND id=? AND approval_status='processing' AND claimed_at=?`)
 .bind(status,retryAt,error,row.customer_id,row.assistant_id,row.id,row.claimed_at).run();
}

/** At-most-one claimed welcome send; uncertain sends are not retried. Approval is independent. */
export async function processGrowthJoin(db:D1Database,customerId:string,assistantId:string,joinId:string,deps:Dependencies):Promise<void>{
 const clock=deps.now??seconds,now=clock(),call=deps.call??growthTelegramCall;
 let row=await loadJoin(db,customerId,assistantId,joinId);
 if(!row||["approved","denied","failed"].includes(row.approval_status))return;
 if(Number(row.retry_at??0)>now)return;
 const botId=row.verified_bot_id;
 const token=await deps.getToken(assistantId);
 if(!token)return;
 // A crashed/ambiguous welcome is not repeated, even if the original request was accepted.
 await db.prepare(`UPDATE growth_join_requests SET welcome_status='unknown',claimed_at=NULL,last_error='welcome_outcome_unknown',retry_at=?
  WHERE customer_id=? AND assistant_id=? AND id=? AND welcome_status='processing' AND claimed_at<=?`)
 .bind(now,customerId,assistantId,joinId,now-GROWTH_JOIN_LEASE_SECONDS).run();
 row=await loadJoin(db,customerId,assistantId,joinId);
 if(!row||row.verified_bot_id!==botId||["approved","denied","failed"].includes(row.approval_status))return;
 if(row.welcome_status==="pending"){
  const claim=await db.prepare(`UPDATE growth_join_requests SET welcome_status='processing',welcome_attempts=welcome_attempts+1,claimed_at=?,retry_at=?
   WHERE customer_id=? AND assistant_id=? AND id=? AND welcome_status='pending' AND approval_status='pending' AND retry_at<=? RETURNING claimed_at,welcome_attempts`)
   .bind(now,now+GROWTH_JOIN_LEASE_SECONDS,customerId,assistantId,joinId,now).first<any>();
  if(!claim)return;
  row={...row,...claim};
  const permanent=row.reachability==="eligible"&&row.private_chat_id;
  if(!await growthEnabled(db,customerId,assistantId)){await finishWelcome(db,row,"skipped",clock(),"growth_disabled");return}
  if(row.reachability==="blocked"||row.consent_state==="withdrawn"){await finishWelcome(db,row,"skipped",clock(),"recipient_unavailable")}
  else if(!permanent&&!welcomeWindowOpen(Number(row.requested_at),clock(),false)){await finishWelcome(db,row,"expired",clock(),"temporary_window_expired")}
  else {
   const target=String(permanent?row.private_chat_id:row.temporary_chat_id);
   let payload;let fallback=false;let markup:any;
   try{markup=growthWelcomeChannelMarkup(row,await actionMarkup(db,row,!permanent,await growthVipMenuMembership(db,row,String(row.telegram_user_id),token,call)))}catch{}
   try{
    const content={kind:row.content_kind,text:String(row.content_text??""),fileId:row.telegram_file_id??undefined,entities:JSON.parse(row.entities_json||"[]")};
    payload=growthTelegramPayload(target,content,markup,row.first_name??null);
   }catch{fallback=true;payload=growthTelegramPayload(target,{kind:"text",text:String(row.fallback_text||"Welcome! Your request has been received.").slice(0,4096)},markup,row.first_name??null)}
   const stillWelcome=async()=>{
    const fresh=await loadJoin(db,customerId,assistantId,joinId);
    return fresh&&fresh.verified_bot_id===botId&&fresh.welcome_status==="processing"&&fresh.approval_status==="pending"&&fresh.claimed_at===row.claimed_at&&fresh.reachability!=="blocked"&&fresh.consent_state!=="withdrawn"&&String(fresh.reachability==="eligible"&&fresh.private_chat_id?fresh.private_chat_id:fresh.temporary_chat_id)===target&&(permanent||welcomeWindowOpen(Number(fresh.requested_at),clock(),false));
   };
   if(!await stillWelcome()){await finishWelcome(db,row,"skipped",clock(),"welcome_state_changed");return}
   let sent=await call(token,payload.method,payload.body);
   let outcome=growthTelegramOutcome(sent);
   if(outcome==="failed"&&!fallback&&sent.error_code===400&&welcomeWindowOpen(Number(row.requested_at),clock(),false)){
    // A definite 400 means Telegram did not accept the media. A plain fallback is safe.
    const plain=growthTelegramPayload(target,{kind:"text",text:String(row.fallback_text||"Welcome! Your request has been received.").slice(0,4096)},markup,row.first_name??null);
    if(!await stillWelcome()){await finishWelcome(db,row,"skipped",clock(),"welcome_state_changed");return}
    sent=await call(token,plain.method,plain.body);outcome=growthTelegramOutcome(sent);
   }
   if(outcome==="sent"){
    await finishWelcome(db,row,"sent",clock(),null,sent.result?.message_id==null?null:String(sent.result.message_id));
   }
   else if(outcome==="retry"&&Number(row.welcome_attempts)<MAX_WELCOME_ATTEMPTS&&welcomeWindowOpen(Number(row.requested_at),clock()+retryDelay(sent),false)){
    await finishWelcome(db,row,"pending",clock(),"telegram_rate_limited",null,clock()+retryDelay(sent));return;
   }else await finishWelcome(db,row,outcome==="unknown"?"unknown":"failed",clock(),outcome==="unknown"?"welcome_outcome_unknown":"welcome_delivery_failed");
  }
 }
 row=await loadJoin(db,customerId,assistantId,joinId);
 if(!row||row.verified_bot_id!==botId||["pending","processing"].includes(row.welcome_status))return;
 const at=clock();
 if(!await growthEnabled(db,customerId,assistantId))return;
 const claimed=await db.prepare(`UPDATE growth_join_requests SET approval_status='processing',approval_attempts=approval_attempts+1,claimed_at=?,retry_at=?
  WHERE customer_id=? AND assistant_id=? AND id=? AND welcome_status NOT IN ('pending','processing')
  AND retry_at<=? AND approval_attempts<?
  AND (approval_status IN ('pending','unknown') OR (approval_status='processing' AND claimed_at<=?))
  RETURNING claimed_at,approval_attempts`)
  .bind(at,at+GROWTH_JOIN_LEASE_SECONDS,customerId,assistantId,joinId,at,MAX_APPROVAL_ATTEMPTS,at-GROWTH_JOIN_LEASE_SECONDS).first<any>();
 if(!claimed)return;
 row={...row,...claimed};
 const stillApproval=async()=>{const fresh=await loadJoin(db,customerId,assistantId,joinId);return fresh&&fresh.verified_bot_id===botId&&fresh.approval_status==='processing'&&fresh.claimed_at===row.claimed_at};
 if(!await stillApproval())return;
 if(Number(row.approval_attempts)>1){
  const current=await call(token,"getChatMember",{chat_id:row.chat_id,user_id:row.telegram_user_id});
  if(current.ok&&telegramMembership(current.result)==="joined"){await approveConfirmed(db,row,clock());return}
 }
 if(!await stillApproval())return;
 const approved=await call(token,"approveChatJoinRequest",{chat_id:row.chat_id,user_id:row.telegram_user_id});
 if(approved.ok&&approved.result===true){await approveConfirmed(db,row,clock());return}
 const current=await call(token,"getChatMember",{chat_id:row.chat_id,user_id:row.telegram_user_id});
 if(current.ok&&telegramMembership(current.result)==="joined"){await approveConfirmed(db,row,clock());return}
 const outcome=growthTelegramOutcome(approved);
 const retryable=outcome==="retry"||outcome==="unknown";
 const retry=retryable&&Number(row.approval_attempts)<MAX_APPROVAL_ATTEMPTS;
 await finishApproval(db,row,retry?"unknown":outcome==="unknown"?"unknown":"failed",retry?clock()+retryDelay(approved):null,retry?"approval_retry_pending":outcome==="unknown"?"approval_outcome_unknown":"approval_failed");
}

export async function recoverGrowthJoins(db:D1Database,deps:Dependencies):Promise<void>{
 const now=(deps.now??seconds)();
 const rows=await db.prepare(`SELECT j.id,j.customer_id,j.assistant_id FROM growth_join_requests j
 JOIN growth_campaigns g ON g.id=j.campaign_id AND g.customer_id=j.customer_id AND g.assistant_id=j.assistant_id AND g.status='active' AND g.auto_approve=1
 JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.verified_at IS NOT NULL
 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
 JOIN assistants a ON a.id=g.assistant_id AND a.customer_id=g.customer_id AND a.status='active' AND a.automation_paused=0
 JOIN customers c ON c.id=g.customer_id AND c.status='active' AND c.automation_paused=0
 JOIN growth_assistant_policies p ON p.customer_id=j.customer_id AND p.assistant_id=j.assistant_id AND p.enabled=1
 JOIN feature_policy fp ON fp.customer_id=j.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
 WHERE j.retry_at IS NOT NULL AND j.retry_at<=? AND j.approval_attempts<5 AND j.approval_status IN ('pending','processing','unknown')
 ORDER BY j.retry_at,j.id LIMIT 10`).bind(now).all<any>();
 for(const row of rows.results??[])await processGrowthJoin(db,row.customer_id,row.assistant_id,row.id,deps).catch(()=>undefined);
}

/** Scope membership updates to known contacts. Separate timestamps prevent older events overriding new state. */
export async function ingestGrowthMembership(db:D1Database,customerId:string,assistantId:string,update:any):Promise<boolean>{
 const member=update.chat_member??update.my_chat_member;
 if(!member?.chat?.id||!Number.isSafeInteger(member.date)||!Number.isSafeInteger(Number(update.update_id)))return false;
 // Safety updates for previously captured contacts must survive entitlement revocation.
 const event=Number(update.update_id),at=Number(member.date),now=seconds();
 if(update.my_chat_member&&member.chat.type==="private"){
  const user=String(member.chat.id);
  if(!validUser(user))return false;
  const status=member.new_chat_member?.status;
  if(status!=="kicked"&&status!=="member")return false;
  await db.prepare(`UPDATE growth_contacts SET reachability=?,reachability_at=?,reachability_event_id=?,updated_at=?
   WHERE customer_id=? AND assistant_id=? AND telegram_user_id=? AND
   (reachability_at<? OR (reachability_at=? AND reachability_event_id<?))`)
   .bind(status==="kicked"?"blocked":"unknown",at,event,now,customerId,assistantId,user,at,at,event).run();
  return true;
 }
 if(member.chat.type!=="channel"||!validChannel(member.chat.id))return false;
 if(update.my_chat_member){
  const status=member.new_chat_member?.status;
  if(!["administrator","creator"].includes(status)||status==="administrator"&&member.new_chat_member.can_invite_users!==true){
   const chat=String(member.chat.id);
   await db.batch([
    db.prepare("UPDATE growth_campaign_settings SET verified_at=NULL WHERE customer_id=? AND assistant_id=? AND campaign_id IN (SELECT id FROM growth_campaigns WHERE customer_id=? AND assistant_id=? AND (general_chat_id=? OR vip_chat_id=? OR studio_chat_id=?))").bind(customerId,assistantId,customerId,assistantId,chat,chat,chat),
    db.prepare("UPDATE growth_campaigns SET status='paused',updated_at=? WHERE customer_id=? AND assistant_id=? AND status='active' AND (general_chat_id=? OR vip_chat_id=? OR studio_chat_id=?)").bind(now,customerId,assistantId,chat,chat,chat)
   ]);
  }
  return true;
 }
 const user=String(member.new_chat_member?.user?.id??""),status=telegramMembership(member.new_chat_member);
 if(!validUser(user)||status==="unknown")return false;
 const chat=String(member.chat.id);
 for(const kind of ["general","vip"] as const){
  await db.prepare(`UPDATE growth_contacts SET ${kind}_membership=?,${kind}_membership_at=?,${kind}_event_id=?,updated_at=?
   WHERE customer_id=? AND assistant_id=? AND telegram_user_id=? AND
    (${kind}_membership_at<? OR (${kind}_membership_at=? AND ${kind}_event_id<?))
    AND campaign_id IN (SELECT g.id FROM growth_campaigns g JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id
    JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
    WHERE g.customer_id=? AND g.assistant_id=? AND g.${kind}_chat_id=? AND g.status IN ('active','paused') AND s.verified_at IS NOT NULL)`)
   .bind(status,at,event,now,customerId,assistantId,user,at,at,event,customerId,assistantId,chat).run();
 }
 return true;
}

import { applyVipTemplate } from "./template.ts";
import { handleGrowthAudienceApi } from "./audience.ts";
import { refreshGrowthVipMembership } from "./acquisition.ts";
import { handleGrowthStudioUpload } from "./studio.ts";
import { handleGrowthActivationApi } from "./activation.ts";
import { handleGrowthVipApi } from "./vip-config.ts";
import { handleGrowthScheduleApi } from "./schedule-config.ts";
import { growthEnabled } from "./policy.ts";
import { normalizeGrowthVipOnboarding, normalizeGrowthResourceLink, normalizeGrowthAdminUrl, growthTelegramPayload, growthActionMarkup, type GrowthMode } from "./telegram.ts";

type Session={customerId:string;userId:string;role:"owner"|"admin"|"member"};
type TelegramDeps={
 getToken:(assistantId:string)=>Promise<string|null>;
 register:(assistantId:string,token:string)=>Promise<boolean>;
 media?:R2Bucket;
 read?:typeof growthTelegramCall;
};
export type TelegramResult={ok:boolean;result?:any;description?:string;error_code?:number;parameters?:{retry_after?:number};transportUnknown?:boolean};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const now=()=>Math.floor(Date.now()/1000);
const str=(value:unknown,max:number)=>typeof value==="string"?value.trim().slice(0,max):"";
const keyPattern=/^[A-Za-z0-9_-]{1,48}$/;
const chatPattern=/^-100[0-9]{1,16}$/;
const invitePattern=/^https:\/\/t\.me\/(?:\+|joinchat\/)[A-Za-z0-9_-]{5,128}$/;
const validId=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=160;

export function normalizeGrowthDraft(body:any){
 const name=str(body?.name,120),assistantId=str(body?.assistantId,160),general=str(body?.generalChatId,24),vip=str(body?.vipChatId,24),studio=str(body?.studioChatId,24);
 const generalLink=str(body?.generalInviteUrl,256),vipLink=str(body?.vipInviteUrl,256),consentSource=str(body?.consentSource,500);
 if(!name||!assistantId||!chatPattern.test(general)||!chatPattern.test(vip)||general===vip||
   (studio&&(!chatPattern.test(studio)||studio===general||studio===vip))||
   (generalLink&&!invitePattern.test(generalLink))||(vipLink&&!invitePattern.test(vipLink))||
   !["channel_first","bot_first"].includes(body?.acquisitionMode??"channel_first"))
   throw new Error("invalid_growth_draft");
 const adminUrl=body.adminChatUrl?normalizeGrowthAdminUrl(str(body.adminChatUrl,256)):null;
 return {name,assistantId,general,vip,studio:studio||null,generalLink:generalLink||null,vipLink:vipLink||null,consentSource,adminUrl,
 acquisitionMode:body.acquisitionMode??"channel_first",autoApprove:body.autoApprove===true?1:0};
}

/** Requests never include tokens in errors or logs. The caller must authorize the scope. */
export async function growthTelegramCall(token:string,method:string,body:Record<string,unknown>={}):Promise<TelegramResult>{
 try{
  const response=await fetch(`https://api.telegram.org/bot${token}/${method}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
  const data=await response.json<TelegramResult>();
  return data&&typeof data.ok==="boolean"?data:{ok:false,transportUnknown:true};
 }catch{return {ok:false,transportUnknown:true};}
}
export async function verifyGrowthChannels(token:string,ids:{general:string;vip:string;studio?:string|null},call=growthTelegramCall){
 const me=await call(token,"getMe");
 if(!me.ok||!me.result?.id||!me.result?.username)throw new Error("growth_bot_unavailable");
 for(const [kind,chatId] of Object.entries(ids)){
  if(!chatId)continue;
  const chat=await call(token,"getChat",{chat_id:chatId});
  if(!chat.ok||chat.result?.type!=="channel"||String(chat.result.id)!==chatId)throw new Error("growth_channel_unavailable:"+kind);
  if((kind==="vip"||kind==="studio")&&(chat.result.username||chat.result.active_usernames?.length))throw new Error("growth_private_channel_required:"+kind);
  const member=await call(token,"getChatMember",{chat_id:chatId,user_id:me.result.id});
  if(!member.ok||!["administrator","creator"].includes(member.result?.status)||
      (kind!=="studio"&&member.result.status!=="creator"&&member.result.can_invite_users!==true))
    throw new Error("growth_admin_invite_permission_required:"+kind);
  if(kind==="studio"&&member.result.status!=="creator"&&member.result.can_post_messages!==true)throw new Error("growth_studio_post_permission_required");
 }
 return {botId:String(me.result.id),username:String(me.result.username)};
}

async function audit(db:D1Database,session:Session,action:string,targetId:string){
 await db.prepare(`INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at)
 VALUES (?,'user',?,? ,?,'growth_campaign',?,?)`).bind(crypto.randomUUID(),session.userId,session.customerId,action,targetId,now()).run();
}
async function campaign(db:D1Database,customerId:string,id:string){
 return db.prepare(`SELECT g.*,s.verified_bot_id,s.verified_bot_username,s.verified_at,s.welcome_content_id,s.welcome_mode,s.welcome_action_keys_json,s.fallback_text,s.vip_link_bot_id,s.general_link_bot_id,s.vip_link_verified_at,s.general_link_verified_at,s.external_consent_enabled,s.consent_attested_at,s.activated_at,s.protected_links_attested_at
 FROM growth_campaigns g LEFT JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id
 WHERE g.customer_id=? AND g.id=? LIMIT 1`).bind(customerId,id).first<any>();
}

export async function handleGrowthCampaignApi(request:Request,db:D1Database,session:Session,deps:TelegramDeps):Promise<Response|null>{
 const path=new URL(request.url).pathname.split("/").filter(Boolean);
 if(path[0]!=="api"||path[1]!=="growth"||path[2]!=="campaigns")return null;
 if(!["owner","admin"].includes(session.role))return json({error:"forbidden"},403);
 const customerId=session.customerId;
 if(path.length===3&&request.method==="GET"){
  const rows=await db.prepare(`SELECT g.*,s.verified_at,s.welcome_content_id,s.welcome_mode,s.verified_bot_username
   FROM growth_campaigns g LEFT JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id
   WHERE g.customer_id=? ORDER BY g.created_at DESC LIMIT 100`).bind(customerId).all();
  return json({campaigns:rows.results??[]});
 }
 if(path.length===3&&request.method==="POST"){
  const body=await request.json<any>().catch(()=>null);
  let input;try{input=normalizeGrowthDraft(body)}catch{return json({error:"invalid_growth_draft"},400)}
  if(!await growthEnabled(db,customerId,input.assistantId))return json({error:"growth_not_enabled"},403);
  const id=crypto.randomUUID(),timestamp=now();
  await db.batch([
   db.prepare(`INSERT INTO growth_campaigns(id,customer_id,assistant_id,name,acquisition_mode,general_chat_id,vip_chat_id,studio_chat_id,
    general_invite_url,vip_invite_url,admin_chat_url,consent_source,auto_approve,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id,customerId,input.assistantId,input.name,input.acquisitionMode,input.general,input.vip,input.studio,
      input.generalLink,input.vipLink,input.adminUrl,input.consentSource,input.autoApprove,timestamp,timestamp),
   db.prepare("INSERT INTO growth_campaign_settings(campaign_id,customer_id,assistant_id,updated_at) VALUES (?,?,?,?)")
    .bind(id,customerId,input.assistantId,timestamp)
  ]);
  await audit(db,session,"growth.draft.created",id);
  return json({id,status:"draft"},201);
 }
 if(!validId(path[3]))return json({error:"campaign_not_found"},404);
 const row=await campaign(db,customerId,path[3]);
 if(!row)return json({error:"campaign_not_found"},404);
 const scope=[customerId,String(row.assistant_id),String(row.id)];
 if(path.length===5&&path[4]==="vip-template"&&request.method==="POST")return applyVipTemplate(request,db,session,row);
 if(path.length===5&&path[4]==="studio-upload")return handleGrowthStudioUpload(request,db,session,row,{getToken:deps.getToken,read:growthTelegramCall});
 const activation=await handleGrowthActivationApi(request,db,session,row,path,{...deps,verify:verifyGrowthChannels});if(activation)return activation;
 const schedule=await handleGrowthScheduleApi(request,db,session,row,path);if(schedule)return schedule;
 const vip=await handleGrowthVipApi(request,db,session,row,path,deps.media);if(vip)return vip;
 const audience=await handleGrowthAudienceApi(request,db,session,row,path);if(audience)return audience;
 // A deliberate hard delete is different from archive. All campaign-scoped
 // SQL children cascade; shared assistant/approval/conversation records do not.
 // External evidence must be purged first using the retryable storage workflow.
 if(path.length===4&&request.method==="DELETE"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  const body=await request.json<any>().catch(()=>null);
  if(body?.confirmed!==true||body?.name!==row.name)return json({error:"growth_delete_name_confirmation_required"},400);
  if(!["draft","paused","archived"].includes(row.status))return json({error:"campaign_must_be_paused"},409);
  const at=now();
  const result=await db.batch([
   db.prepare(`DELETE FROM growth_campaigns WHERE customer_id=? AND assistant_id=? AND id=? AND name=? AND status IN ('draft','paused','archived')
    AND NOT EXISTS(SELECT 1 FROM growth_vip_applications v WHERE v.customer_id=growth_campaigns.customer_id AND v.assistant_id=growth_campaigns.assistant_id AND v.campaign_id=growth_campaigns.id AND (v.status IN ('capturing','evidence_ready','review') OR v.evidence_hold=1 OR v.evidence_r2_key IS NOT NULL OR v.invite_status='processing' OR v.notice_status='processing'))
    AND NOT EXISTS(SELECT 1 FROM growth_deliveries d WHERE d.customer_id=growth_campaigns.customer_id AND d.assistant_id=growth_campaigns.assistant_id AND d.campaign_id=growth_campaigns.id AND d.status='processing')
    AND NOT EXISTS(SELECT 1 FROM growth_join_requests j WHERE j.customer_id=growth_campaigns.customer_id AND j.assistant_id=growth_campaigns.assistant_id AND j.campaign_id=growth_campaigns.id AND (j.welcome_status='processing' OR j.approval_status='processing'))
    AND NOT EXISTS(SELECT 1 FROM growth_vip_join_requests j WHERE j.customer_id=growth_campaigns.customer_id AND j.assistant_id=growth_campaigns.assistant_id AND j.campaign_id=growth_campaigns.id AND j.status='processing')
    AND NOT EXISTS(SELECT 1 FROM growth_start_events e WHERE e.customer_id=growth_campaigns.customer_id AND e.assistant_id=growth_campaigns.assistant_id AND e.campaign_id=growth_campaigns.id AND (e.welcome_status='processing' OR e.invite_status='processing'))
    AND NOT EXISTS(SELECT 1 FROM growth_action_events e WHERE e.customer_id=growth_campaigns.customer_id AND e.assistant_id=growth_campaigns.assistant_id AND e.campaign_id=growth_campaigns.id AND e.status='processing')`).bind(...scope,row.name),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,?,'growth.campaign.deleted','growth_campaign',?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,customerId,row.id,at)
  ]);
  return Number(result[0]?.meta.changes||0)?json({ok:true,deleted:true}):json({error:"growth_delete_requires_no_pending_work_or_stored_evidence"},409);
 }
 if(path.length===5&&["archive","restore"].includes(path[4])&&request.method==="POST"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  const body=await request.json<any>().catch(()=>null);
  if(body?.confirmed!==true)return json({error:"growth_confirmation_required"},400);
  const restoring=path[4]==="restore",at=now();
  const result=await db.batch([
   db.prepare(`UPDATE growth_campaigns SET status=CASE WHEN ?=1 THEN CASE WHEN EXISTS(SELECT 1 FROM growth_campaign_settings s WHERE s.campaign_id=growth_campaigns.id AND s.activated_at IS NOT NULL) THEN 'paused' ELSE 'draft' END ELSE 'archived' END,updated_at=?
    WHERE customer_id=? AND assistant_id=? AND id=? AND ((?=1 AND status='archived') OR (?=0 AND status IN ('draft','paused')
    AND NOT EXISTS(SELECT 1 FROM growth_vip_applications v WHERE v.customer_id=growth_campaigns.customer_id AND v.assistant_id=growth_campaigns.assistant_id AND v.campaign_id=growth_campaigns.id AND v.status IN ('awaiting_evidence','capturing','evidence_ready','review'))
    AND NOT EXISTS(SELECT 1 FROM growth_deliveries d WHERE d.customer_id=growth_campaigns.customer_id AND d.assistant_id=growth_campaigns.assistant_id AND d.campaign_id=growth_campaigns.id AND d.status='processing')))`).bind(restoring?1:0,at,...scope,restoring?1:0,restoring?1:0),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,?,?,'growth_campaign',?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,customerId,restoring?"growth.campaign.restored":"growth.campaign.archived",row.id,at)
  ]);
  return Number(result[0]?.meta.changes||0)?json({ok:true}):json({error:"growth_archive_requires_pause_and_no_pending_review"},409);
 }
 if(path.length===4&&request.method==="GET"){
  const library=await db.prepare(`SELECT * FROM (
 SELECT co.id,co.kind,co.text,co.source_chat_id,co.source_message_id,co.revision,co.created_at,co.studio_source_time,co.studio_checked_at,co.studio_missing_count,co.studio_archived_at,
 CASE WHEN co.source_chat_id IS NOT NULL AND co.source_message_id IS NOT NULL THEN (SELECT json_group_array(alias.id) FROM growth_content alias WHERE alias.customer_id=co.customer_id AND alias.assistant_id=co.assistant_id AND alias.campaign_id=co.campaign_id AND alias.source_chat_id=co.source_chat_id AND alias.source_message_id=co.source_message_id AND alias.id<>co.id) ELSE '[]' END AS alias_ids
 FROM growth_content co WHERE co.customer_id=? AND co.assistant_id=? AND co.campaign_id=? AND co.studio_is_current=1 AND co.studio_archived_at IS NULL ORDER BY co.created_at DESC LIMIT 100)
 UNION ALL SELECT * FROM (
 SELECT id,kind,text,source_chat_id,source_message_id,revision,created_at,studio_source_time,studio_checked_at,studio_missing_count,studio_archived_at,'[]' AS alias_ids FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND studio_is_current=1 AND studio_archived_at IS NOT NULL ORDER BY studio_archived_at DESC LIMIT 25)`).bind(...scope,...scope).all<any>();
  const content={results:(library.results??[]).filter(x=>x.studio_archived_at==null)};
  const archivedContent=(library.results??[]).filter(x=>x.studio_archived_at!=null);
  const actions=await db.prepare("SELECT id,action_key,label,kind,config_json FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY created_at ASC LIMIT 100").bind(...scope).all();
  return json({campaign:row,content:content.results??[],archivedContent,actions:actions.results??[]});
 }
 // These controls are portal-only. No additional customer-facing consent or Start prompt.
 if(path[4]==="contacts"&&validId(path[5])&&path.length===7&&path[6]==="refresh-vip"&&request.method==="POST"){
  if(!await growthEnabled(db,customerId,String(row.assistant_id)))return json({error:"growth_not_enabled"},403);
  const contact=await db.prepare(`SELECT ct.id AS contact_id,ct.customer_id,ct.assistant_id,ct.campaign_id,ct.telegram_user_id,ct.vip_membership_at,ct.vip_event_id,g.vip_chat_id,s.verified_bot_id
   FROM growth_contacts ct JOIN growth_campaigns g ON g.id=ct.campaign_id AND g.customer_id=ct.customer_id AND g.assistant_id=ct.assistant_id
   JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id
   JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
   WHERE ct.customer_id=? AND ct.assistant_id=? AND ct.campaign_id=? AND ct.id=? AND g.status IN ('draft','paused','active') AND s.verified_at IS NOT NULL`).bind(...scope,path[5]).first<any>();
  if(!contact)return json({error:"growth_contact_or_channel_unverified"},409);
  const token=await deps.getToken(contact.assistant_id);if(!token)return json({error:"growth_bot_unavailable"},409);
  const result=await refreshGrowthVipMembership(db,contact,token,deps.read??growthTelegramCall);
  if(result.error)return json({error:result.error,retryAfter:result.retrySeconds},result.error==="vip_membership_rate_limited"?429:409);
  const fresh=await db.prepare("SELECT vip_membership,vip_membership_at FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?").bind(...scope,path[5]).first();
  return fresh?json({ok:true,...fresh}):json({error:"growth_contact_not_found"},404);
 }
 if(path[4]==="contacts"&&validId(path[5])&&path.length===7&&path[6]==="website-qualified"&&request.method==="POST"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  if(!await growthEnabled(db,customerId,String(row.assistant_id)))return json({error:"growth_not_enabled"},403);
  if((await request.json<any>().catch(()=>null))?.confirmed!==true)return json({error:"growth_confirmation_required"},400);
  const at=now();
  const result=await db.batch([
   db.prepare(`UPDATE growth_contacts SET consent_state='granted',consent_source='website_acquisition_owner_confirmed',consent_at=?,updated_at=?
    WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND consent_state='unknown' AND reachability<>'blocked'
    AND NOT EXISTS(SELECT 1 FROM growth_deleted_contact_withdrawals w WHERE w.customer_id=growth_contacts.customer_id AND w.assistant_id=growth_contacts.assistant_id AND w.telegram_user_id=growth_contacts.telegram_user_id)
    AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.id=growth_contacts.campaign_id AND g.customer_id=growth_contacts.customer_id AND g.assistant_id=growth_contacts.assistant_id AND g.status IN ('active','paused','draft'))`).bind(at,at,...scope,path[5]),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,?,'growth.contact.website_qualified','growth_contact',?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,customerId,path[5],at)
  ]);
  return Number(result[0]?.meta.changes||0)?json({ok:true}):json({error:"growth_contact_not_qualifiable"},409);
 }
 if(path[4]==="contacts"&&validId(path[5])&&path.length===6&&request.method==="DELETE"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  if((await request.json<any>().catch(()=>null))?.confirmed!==true)return json({error:"growth_confirmation_required"},400);
  const result=await db.batch([
   db.prepare(`DELETE FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?
    AND consent_state<>'withdrawn' AND reachability<>'blocked'
    AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.customer_id=growth_contacts.customer_id AND g.assistant_id=growth_contacts.assistant_id AND g.id=growth_contacts.campaign_id AND g.status IN ('draft','paused'))
    AND NOT EXISTS(SELECT 1 FROM growth_vip_applications v WHERE v.customer_id=growth_contacts.customer_id AND v.assistant_id=growth_contacts.assistant_id AND v.campaign_id=growth_contacts.campaign_id AND v.contact_id=growth_contacts.id AND (v.status IN ('capturing','evidence_ready','review') OR v.evidence_hold=1 OR v.evidence_r2_key IS NOT NULL OR v.invite_status='processing' OR v.notice_status='processing'))
    AND NOT EXISTS(SELECT 1 FROM growth_deliveries d WHERE d.customer_id=growth_contacts.customer_id AND d.assistant_id=growth_contacts.assistant_id AND d.campaign_id=growth_contacts.campaign_id AND d.contact_id=growth_contacts.id AND d.status='processing')
    AND NOT EXISTS(SELECT 1 FROM growth_join_requests j WHERE j.customer_id=growth_contacts.customer_id AND j.assistant_id=growth_contacts.assistant_id AND j.campaign_id=growth_contacts.campaign_id AND j.contact_id=growth_contacts.id AND (j.welcome_status='processing' OR j.approval_status='processing'))
    AND NOT EXISTS(SELECT 1 FROM growth_vip_join_requests j WHERE j.customer_id=growth_contacts.customer_id AND j.assistant_id=growth_contacts.assistant_id AND j.campaign_id=growth_contacts.campaign_id AND j.contact_id=growth_contacts.id AND j.status='processing')
    AND NOT EXISTS(SELECT 1 FROM growth_start_events e WHERE e.customer_id=growth_contacts.customer_id AND e.assistant_id=growth_contacts.assistant_id AND e.campaign_id=growth_contacts.campaign_id AND e.contact_id=growth_contacts.id AND (e.welcome_status='processing' OR e.invite_status='processing'))
    AND NOT EXISTS(SELECT 1 FROM growth_action_events e WHERE e.customer_id=growth_contacts.customer_id AND e.assistant_id=growth_contacts.assistant_id AND e.campaign_id=growth_contacts.campaign_id AND e.contact_id=growth_contacts.id AND e.status='processing')`).bind(...scope,path[5]),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,?,'growth.contact.deleted','growth_campaign',?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,customerId,row.id,now())
  ]);
  return Number(result[0]?.meta.changes||0)?json({ok:true}):json({error:"growth_contact_delete_blocked"},409);
 }
 if(path[4]==="contacts"&&validId(path[5])&&path[6]==="consent"&&path.length===7&&request.method==="PATCH"){
  const body=await request.json<any>().catch(()=>null),source=str(body?.source,500),state=body?.state;
  if(!["granted","withdrawn"].includes(state)||!source)return json({error:"growth_consent_evidence_required"},400);
  if(state==="granted"&&!await growthEnabled(db,customerId,String(row.assistant_id)))return json({error:"growth_not_enabled"},403);
  const result=await db.prepare("UPDATE growth_contacts SET consent_state=?,consent_source=?,consent_at=?,updated_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?").bind(state,source,now(),now(),...scope,path[5]).run();
  if(!Number(result.meta.changes||0))return json({error:"growth_contact_not_found"},404);
  await audit(db,session,"growth.contact.consent."+state,path[5]);
  return json({ok:true});
 }
 if(!await growthEnabled(db,customerId,String(row.assistant_id)))return json({error:"growth_not_enabled"},403);
 // Label-only edits are safe on a live campaign: retain the stable action key,
 // kind and full config. No message is sent and no campaign status is changed.
 if(path.length===7&&path[4]==="actions"&&path[6]==="label"&&request.method==="PATCH"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  if(!["draft","paused","active"].includes(row.status))return json({error:"growth_campaign_not_editable"},409);
  const body=await request.json<any>().catch(()=>null),key=path[5],label=typeof body?.label==="string"?body.label.trim():"";
  if(!keyPattern.test(key)||!label||label.length>120||label.startsWith("/")||["Get campaign updates","Join Free Channel + updates","Join Free Channel"].includes(label)||/^(?:stop|unsubscribe|stop (?:promotions|promotional messages|marketing|reminders|follow-?ups)|unsubscribe (?:promotions|marketing|reminders|follow-?ups)|no (?:promotions|follow-?ups))\s*[.!]?$/i.test(label))return json({error:"invalid_growth_action_label"},400);
  if(typeof body?.expectedLabel!=="string")return json({error:"growth_configuration_changed_reload"},409);
  const current=await db.prepare("SELECT label FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_key=?").bind(...scope,key).first<{label:string}>();
  if(!current)return json({error:"growth_action_not_found"},404);
  if(current.label!==body.expectedLabel)return json({error:"growth_configuration_changed_reload"},409);
  if(current.label===label)return json({ok:true,unchanged:true});
  const at=now();
  const result=await db.batch([
   db.prepare(`UPDATE growth_actions SET label=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_key=? AND label=?
    AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.customer_id=growth_actions.customer_id AND g.assistant_id=growth_actions.assistant_id AND g.id=growth_actions.campaign_id AND g.status IN ('draft','paused','active'))
    AND NOT EXISTS(SELECT 1 FROM growth_actions other WHERE other.customer_id=growth_actions.customer_id AND other.assistant_id=growth_actions.assistant_id AND other.campaign_id=growth_actions.campaign_id AND other.action_key<>growth_actions.action_key AND other.label=?)`).bind(label,...scope,key,body.expectedLabel,label),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,?,'growth.action.label.updated','growth_campaign',?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,customerId,row.id,at)
  ]);
  if(!Number(result[0]?.meta.changes||0))return json({error:"growth_label_conflict_or_changed"},409);
  return json({ok:true});
 }
 if(!["draft","paused"].includes(row.status))return json({error:"campaign_must_be_paused"},409);
 if(path.length===4&&request.method==="PATCH"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  const body=await request.json<any>().catch(()=>null);
  const old=body?.expected;
  const editFields=["name","acquisition_mode","general_chat_id","vip_chat_id","studio_chat_id","general_invite_url","vip_invite_url","admin_chat_url","auto_approve","status","updated_at"];
  if(!old||editFields.some(k=>(old[k]??null)!==(row[k]??null)))return json({error:"growth_configuration_changed_reload"},409);
  let input;try{input=normalizeGrowthDraft({...body,assistantId:row.assistant_id,consentSource:row.consent_source})}catch{return json({error:"invalid_growth_draft"},400)}
  if(input.general!==row.general_chat_id&&input.generalLink===row.general_invite_url)input.generalLink=null;
  if(input.vip!==row.vip_chat_id&&input.vipLink===row.vip_invite_url)input.vipLink=null;
  const channelChanged=input.general!==row.general_chat_id||input.vip!==row.vip_chat_id||input.studio!==(row.studio_chat_id??null);
  const generalChanged=input.general!==row.general_chat_id||input.generalLink!==(row.general_invite_url??null);
  const acquisitionChanged=generalChanged||input.acquisitionMode!==row.acquisition_mode;
  const vipChanged=input.vip!==row.vip_chat_id||input.vipLink!==(row.vip_invite_url??null);
  if(channelChanged&&(row.status!=="draft"||row.activated_at))return json({error:"growth_channels_locked_after_activation"},409);
  const at=now();
  const result=await db.batch([
   db.prepare(`UPDATE growth_campaigns SET name=?,acquisition_mode=?,general_chat_id=?,vip_chat_id=?,studio_chat_id=?,general_invite_url=?,vip_invite_url=?,admin_chat_url=?,auto_approve=?,updated_at=?
    WHERE customer_id=? AND assistant_id=? AND id=? AND status=? AND updated_at=? AND general_chat_id=? AND vip_chat_id=? AND studio_chat_id IS ? AND general_invite_url IS ? AND vip_invite_url IS ? AND name=? AND acquisition_mode=? AND admin_chat_url IS ? AND auto_approve=?`)
    .bind(input.name,input.acquisitionMode,input.general,input.vip,input.studio,input.generalLink,input.vipLink,input.adminUrl,input.autoApprove,at,...scope,row.status,row.updated_at,row.general_chat_id,row.vip_chat_id,row.studio_chat_id??null,row.general_invite_url??null,row.vip_invite_url??null,row.name,row.acquisition_mode,row.admin_chat_url??null,row.auto_approve),
   db.prepare(`UPDATE growth_campaign_settings SET
    verified_at=CASE WHEN ? THEN NULL ELSE verified_at END,
    general_link_bot_id=CASE WHEN ? THEN NULL ELSE general_link_bot_id END,general_link_verified_at=CASE WHEN ? THEN NULL ELSE general_link_verified_at END,
    vip_link_bot_id=CASE WHEN ? THEN NULL ELSE vip_link_bot_id END,vip_link_verified_at=CASE WHEN ? THEN NULL ELSE vip_link_verified_at END,
    external_consent_enabled=CASE WHEN ? THEN 0 ELSE external_consent_enabled END,consent_attested_at=CASE WHEN ? THEN NULL ELSE consent_attested_at END,consent_attested_by=CASE WHEN ? THEN NULL ELSE consent_attested_by END,updated_at=?
    WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND changes()>0`)
    .bind(channelChanged?1:0,generalChanged?1:0,generalChanged?1:0,vipChanged?1:0,vipChanged?1:0,acquisitionChanged?1:0,acquisitionChanged?1:0,acquisitionChanged?1:0,at,...scope),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,?,'growth.draft.updated','growth_campaign',?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,customerId,row.id,at)
  ]);
  if(!Number(result[0]?.meta.changes||0))return json({error:"growth_configuration_changed_reload"},409);
  return json({ok:true,verificationRequired:channelChanged});
 }
 if(path[4]==="verify"&&path.length===5&&request.method==="POST"){
  const token=await deps.getToken(row.assistant_id);
  if(!token)return json({error:"growth_bot_unavailable"},409);
  let verified;try{verified=await verifyGrowthChannels(token,{general:row.general_chat_id,vip:row.vip_chat_id,studio:row.studio_chat_id})}
  catch(error){
   await db.prepare(`UPDATE growth_campaign_settings SET verified_at=NULL WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND verified_at IS ? AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.id=growth_campaign_settings.campaign_id AND g.customer_id=growth_campaign_settings.customer_id AND g.assistant_id=growth_campaign_settings.assistant_id AND g.status IN ('draft','paused') AND g.general_chat_id=? AND g.vip_chat_id=? AND g.studio_chat_id IS ?)`).bind(...scope,row.verified_at??null,row.general_chat_id,row.vip_chat_id,row.studio_chat_id??null).run();
   return json({error:error instanceof Error?error.message:"growth_channel_verification_failed"},409)
  }
  const current=await db.prepare("SELECT external_id FROM assistant_channels WHERE customer_id=? AND assistant_id=? AND channel='telegram' AND status='active' LIMIT 1").bind(customerId,row.assistant_id).first<any>();
  if(String(current?.external_id)!==verified.botId)return json({error:"growth_bot_identity_changed"},409);
  if(!await growthEnabled(db,customerId,row.assistant_id))return json({error:"growth_not_enabled"},403);
  if(!await deps.register(row.assistant_id,token))return json({error:"growth_webhook_registration_failed"},502);
  const saved=await db.prepare(`UPDATE growth_campaign_settings SET verified_bot_id=?,verified_bot_username=?,verified_at=?,updated_at=?
   WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.id=growth_campaign_settings.campaign_id AND g.customer_id=growth_campaign_settings.customer_id AND g.assistant_id=growth_campaign_settings.assistant_id AND g.status IN ('draft','paused') AND g.general_chat_id=? AND g.vip_chat_id=? AND g.studio_chat_id IS ?)`).bind(verified.botId,verified.username,now(),now(),...scope,row.general_chat_id,row.vip_chat_id,row.studio_chat_id??null).run();
  if(!Number(saved.meta.changes||0))return json({error:"growth_configuration_changed_reload"},409);
  await audit(db,session,"growth.channels.verified",row.id);
  return json({ok:true,botUsername:verified.username});
 }
 if(path[4]==="external-consent"&&path.length===5&&request.method==="PATCH"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  const body=await request.json<any>().catch(()=>null);
  if(typeof body?.enabled!=="boolean")return json({error:"invalid_growth_consent"},400);
  if(body.enabled&&(body.upstreamExplicitConsent!==true||body.dedicatedLinkControlled!==true||!row.consent_source||!row.general_link_verified_at||row.general_link_bot_id!==row.verified_bot_id))return json({error:"growth_external_consent_attestation_required"},409);
  const at=now();
  await db.prepare("UPDATE growth_campaign_settings SET external_consent_enabled=?,consent_attested_at=?,consent_attested_by=?,updated_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=?").bind(body.enabled?1:0,body.enabled?at:null,body.enabled?session.userId:null,at,...scope).run();
  await audit(db,session,"growth.external_consent.updated",row.id);
  return json({ok:true});
 }
 if(path[4]==="invites"&&path.length===5&&request.method==="POST"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  const body=await request.json<any>().catch(()=>null),kind=body?.kind;
  if(!["general","vip"].includes(kind)||!row.verified_at||!row.verified_bot_id)return json({error:"growth_channel_verification_required"},409);
  const prefix=kind==="general"?"general":"vip",token=await deps.getToken(row.assistant_id);
  if(!token)return json({error:"growth_bot_unavailable"},409);
  const me=await growthTelegramCall(token,"getMe");
  if(!me.ok||String(me.result?.id)!==String(row.verified_bot_id))return json({error:"growth_bot_identity_changed"},409);
  const created=await growthTelegramCall(token,"createChatInviteLink",{chat_id:row[prefix+"_chat_id"],name:"Assist "+prefix+" requests",creates_join_request:true});
  if(!created.ok||created.result?.creates_join_request!==true||String(created.result?.creator?.id)!==String(row.verified_bot_id)||!invitePattern.test(String(created.result?.invite_link??"")))return json({error:"growth_invite_creation_failed"},502);
  const link=String(created.result.invite_link),at=now();
  const result=await db.batch([
   db.prepare("UPDATE growth_campaigns SET "+prefix+"_invite_url=?,updated_at=? WHERE customer_id=? AND assistant_id=? AND id=? AND status IN ('draft','paused') AND "+prefix+"_chat_id=? AND "+prefix+"_invite_url IS ? AND EXISTS(SELECT 1 FROM growth_campaign_settings s WHERE s.campaign_id=growth_campaigns.id AND s.customer_id=growth_campaigns.customer_id AND s.assistant_id=growth_campaigns.assistant_id AND s.verified_at IS NOT NULL AND s.verified_bot_id=?)").bind(link,at,...scope,row[prefix+"_chat_id"],row[prefix+"_invite_url"]??null,row.verified_bot_id),
   db.prepare("UPDATE growth_campaign_settings SET "+prefix+"_link_bot_id=?,"+prefix+"_link_verified_at=?,updated_at=?"+(kind==="general"?",external_consent_enabled=0,consent_attested_at=NULL,consent_attested_by=NULL":"")+" WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND verified_bot_id=? AND changes()>0").bind(row.verified_bot_id,at,at,...scope,row.verified_bot_id)
  ]);
  if(!Number(result[0]?.meta.changes||0))return json({error:"growth_configuration_changed_reload"},409);
  await audit(db,session,"growth.invite.created."+prefix,row.id);
  return json({ok:true,inviteUrl:link});
 }
 // Paused owners may modify published content and remove unreferenced items.
 // A remaining live or historical content reference must be removed explicitly.
 if(path.length===6&&["content","actions"].includes(path[4])&&["DELETE","PATCH"].includes(request.method)){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  if(!["draft","paused"].includes(row.status))return json({error:"campaign_must_be_paused"},409);
  const body=await request.json<any>().catch(()=>null);
  if(body?.confirmed!==true)return json({error:"growth_confirmation_required"},400);
  const draftGuard=(table:string)=>`EXISTS(SELECT 1 FROM growth_campaigns g JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id WHERE g.id=${table}.campaign_id AND g.customer_id=${table}.customer_id AND g.assistant_id=${table}.assistant_id AND g.status IN ('draft','paused'))
    AND NOT EXISTS(SELECT 1 FROM growth_action_events busy WHERE busy.customer_id=${table}.customer_id AND busy.assistant_id=${table}.assistant_id AND busy.campaign_id=${table}.campaign_id AND busy.status='processing')
    AND NOT EXISTS(SELECT 1 FROM growth_deliveries busy WHERE busy.customer_id=${table}.customer_id AND busy.assistant_id=${table}.assistant_id AND busy.campaign_id=${table}.campaign_id AND busy.status='processing')
    AND NOT EXISTS(SELECT 1 FROM growth_join_requests busy WHERE busy.customer_id=${table}.customer_id AND busy.assistant_id=${table}.assistant_id AND busy.campaign_id=${table}.campaign_id AND busy.welcome_status='processing')
    AND NOT EXISTS(SELECT 1 FROM growth_start_events busy WHERE busy.customer_id=${table}.customer_id AND busy.assistant_id=${table}.assistant_id AND busy.campaign_id=${table}.campaign_id AND busy.welcome_status='processing')`;
  let statement:D1PreparedStatement;
  if(path[4]==="content"){
   const co="growth_content",where=`customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND (source_chat_id IS NULL OR source_message_id IS NULL) AND ${draftGuard(co)}`;
   if(request.method==="PATCH"){
    const value=str(body.text,body.kind==="text"?4096:1024);
    if((body.kind==="text"&&!value)||!["text","photo","video"].includes(body.kind)||typeof body.expectedText!=="string")return json({error:"growth_text_required"},400);
    statement=db.prepare(`UPDATE growth_content SET text=?,entities_json='[]' WHERE ${where} AND kind=? AND text=?`).bind(value,...scope,path[5],body.kind,body.expectedText);
   }else{
    const ref=(table:string)=>`${table}.customer_id=${co}.customer_id AND ${table}.assistant_id=${co}.assistant_id AND ${table}.campaign_id=${co}.campaign_id`;
    statement=db.prepare(`DELETE FROM growth_content WHERE ${where}
     AND NOT EXISTS(SELECT 1 FROM growth_campaign_settings s WHERE ${ref("s")} AND s.welcome_content_id=${co}.id)
     AND NOT EXISTS(SELECT 1 FROM growth_actions a WHERE ${ref("a")} AND ((a.kind='content' AND json_extract(a.config_json,'$.contentId')=${co}.id) OR (a.kind='vip' AND json_extract(a.config_json,'$.onboardingContentId')=${co}.id)))
     AND NOT EXISTS(SELECT 1 FROM growth_steps st WHERE ${ref("st")} AND st.content_id=${co}.id)
     AND NOT EXISTS(SELECT 1 FROM growth_broadcasts b WHERE ${ref("b")} AND b.content_id=${co}.id)
     AND NOT EXISTS(SELECT 1 FROM growth_deliveries d WHERE ${ref("d")} AND d.content_id=${co}.id)`).bind(...scope,path[5]);
   }
  }else{
   if(request.method!=="DELETE")return json({error:"method_not_allowed"},405);
   const a="growth_actions",ref=(table:string)=>`${table}.customer_id=${a}.customer_id AND ${table}.assistant_id=${a}.assistant_id AND ${table}.campaign_id=${a}.campaign_id`;
   statement=db.prepare(`DELETE FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_key=? AND ${draftGuard(a)}
    AND NOT EXISTS(SELECT 1 FROM growth_campaign_settings s,json_each(s.welcome_action_keys_json) j WHERE ${ref("s")} AND j.value=${a}.action_key)
    AND NOT EXISTS(SELECT 1 FROM growth_actions m,json_each(m.config_json,'$.actionKeys') j WHERE ${ref("m")} AND m.kind='menu' AND j.value=${a}.action_key)
    AND NOT EXISTS(SELECT 1 FROM growth_steps st,json_each(st.action_keys_json) j WHERE ${ref("st")} AND j.value=${a}.action_key)
    AND NOT EXISTS(SELECT 1 FROM growth_broadcasts b,json_each(b.action_keys_json) j WHERE ${ref("b")} AND j.value=${a}.action_key)
    AND NOT EXISTS(SELECT 1 FROM growth_deliveries d,json_each(d.action_keys_json) j WHERE ${ref("d")} AND j.value=${a}.action_key)
    AND NOT EXISTS(SELECT 1 FROM growth_action_events ev WHERE ${ref("ev")} AND ev.action_id=${a}.id AND ev.status='processing')`).bind(...scope,path[5]);
  }
  const result=await db.batch([statement,db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,?,?,'growth_campaign',?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,customerId,"growth."+path[4]+"."+request.method.toLowerCase(),row.id,now())]);
  return Number(result[0]?.meta.changes||0)?json({ok:true}):json({error:"growth_item_in_use_or_changed"},409);
 }
 if(path[4]==="content"&&path.length===5&&request.method==="POST"){
  const body=await request.json<any>().catch(()=>null),text=str(body?.text,4096);
  if(!text)return json({error:"growth_text_required"},400);
  const id=crypto.randomUUID();
  await db.prepare("INSERT INTO growth_content(id,customer_id,assistant_id,campaign_id,kind,text,created_at) VALUES (?,?,?,?,'text',?,?)").bind(id,...scope,text,now()).run();
  return json({id},201);
 }
 if(path[4]==="actions"&&path.length===5&&["POST","PATCH"].includes(request.method)){
  const editing=request.method==="PATCH";
  if(editing&&session.role!=="owner")return json({error:"owner_required"},403);
  if(editing&&!["draft","paused"].includes(row.status))return json({error:"campaign_must_be_paused"},409);
  const body=await request.json<any>().catch(()=>null),actionKey=str(body?.key,48),label=str(body?.label,120),kind=str(body?.kind,20);
  if(!keyPattern.test(actionKey)||!label||!["content","menu","sequence","vip","ai","human","url"].includes(kind))return json({error:"invalid_growth_action"},400);
  if(["Get campaign updates","Join Free Channel + updates","Join Free Channel"].includes(label))return json({error:"growth_reserved_action_label"},400);
  const config:Record<string,unknown>={};
  if(kind==="content"){
   const direct=body.openResourceDirectly===true;
   try{const link=normalizeGrowthResourceLink(body.resourceUrl,body.resourceLabel||(direct?label:""));if(link)config.resourceLink=link;if(direct){if(!link)throw Error("invalid_growth_resource_link");config.openResourceDirectly=true}}catch{return json({error:"invalid_growth_resource_link"},400)}
   if(body.contentId||!direct){
    if(!validId(body.contentId)||!await db.prepare("SELECT id FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND studio_archived_at IS NULL AND (kind='text' OR source_bot_id=?)").bind(...scope,body.contentId,row.verified_bot_id??"").first())return json({error:"growth_content_not_found"},404);
    config.contentId=body.contentId;
   }
   if(body.repeatBehavior!=null&&!["reuse","resend"].includes(body.repeatBehavior))return json({error:"invalid_growth_repeat_behavior"},400);
   if(body.repeatBehavior==="resend")config.repeatBehavior="resend";
  }else if(kind==="menu"){
   const keys=body?.actionKeys,message=str(body?.message,4096);
   if(!message||!Array.isArray(keys)||keys.length<1||keys.length>8||keys.some(k=>typeof k!=="string"||!keyPattern.test(k))||new Set(keys).size!==keys.length||keys.includes(actionKey))return json({error:"invalid_growth_menu"},400);
   const rows=await db.prepare("SELECT action_key,label FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_key IN ("+keys.map(()=>"?").join(",")+")").bind(...scope,...keys).all<any>();
   if(rows.results?.length!==keys.length||new Set(rows.results.map(r=>r.label)).size!==keys.length)return json({error:"growth_menu_actions_invalid"},400);
   config.actionKeys=keys;config.message=message;if(body.hideForVipMembers===true)config.hideForVipMembers=true;
  }else if(kind==="vip"){
   if(!validId(body.methodId)||!await db.prepare("SELECT id FROM growth_vip_methods WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?").bind(...scope,body.methodId).first())return json({error:"growth_vip_method_not_found"},404);
   config.methodId=body.methodId;
   try{const opts=normalizeGrowthVipOnboarding(body,/^tpl(?:yes|no)_/.test(actionKey)?30:7);if(opts.onboardingContentId&&!await db.prepare("SELECT id FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND studio_archived_at IS NULL AND (kind='text' OR source_bot_id=?)").bind(...scope,opts.onboardingContentId,row.verified_bot_id??"").first())return json({error:"growth_content_not_found"},404);Object.assign(config,opts)}catch{return json({error:"invalid_growth_vip_onboarding"},400)}
  }else if(kind==="sequence"){
   const key=str(body.sequenceKey,48),version=Number(body.sequenceVersion);
   if(!keyPattern.test(key)||!Number.isSafeInteger(version)||version<1||!await db.prepare("SELECT id FROM growth_sequences WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND sequence_key=? AND version=?").bind(...scope,key,version).first())return json({error:"growth_sequence_not_found"},404);
   config.sequenceKey=key;config.sequenceVersion=version;
  }else if(kind==="url"){
   try{config.url=normalizeGrowthAdminUrl(str(body.url,256))}catch{return json({error:"invalid_growth_admin_url"},400)}
  }
  if(["content","menu"].includes(kind)){
   const prompt=str(body.menuPrompt,4096);if(prompt)config.menuPrompt=prompt;
  }
  if(editing){
   // An explicit paused edit changes future handling of the existing action key.
   const old=body.expected;
   if(!old||typeof old.label!=="string"||typeof old.kind!=="string"||typeof old.config_json!=="string")return json({error:"growth_configuration_changed_reload"},409);
   let result;try{result=await db.prepare(`UPDATE growth_actions SET label=?,kind=?,config_json=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_key=? AND label=? AND kind=? AND config_json=?
    AND EXISTS(SELECT 1 FROM growth_campaigns g JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id WHERE g.id=growth_actions.campaign_id AND g.customer_id=growth_actions.customer_id AND g.assistant_id=growth_actions.assistant_id AND g.status IN ('draft','paused'))
    AND NOT EXISTS(SELECT 1 FROM growth_action_events busy WHERE busy.customer_id=growth_actions.customer_id AND busy.assistant_id=growth_actions.assistant_id AND busy.campaign_id=growth_actions.campaign_id AND busy.status='processing')
    AND NOT EXISTS(SELECT 1 FROM growth_deliveries busy WHERE busy.customer_id=growth_actions.customer_id AND busy.assistant_id=growth_actions.assistant_id AND busy.campaign_id=growth_actions.campaign_id AND busy.status='processing')
    AND NOT EXISTS(SELECT 1 FROM growth_join_requests busy WHERE busy.customer_id=growth_actions.customer_id AND busy.assistant_id=growth_actions.assistant_id AND busy.campaign_id=growth_actions.campaign_id AND busy.welcome_status='processing')
    AND NOT EXISTS(SELECT 1 FROM growth_start_events busy WHERE busy.customer_id=growth_actions.customer_id AND busy.assistant_id=growth_actions.assistant_id AND busy.campaign_id=growth_actions.campaign_id AND busy.welcome_status='processing')`)
    .bind(label,kind,JSON.stringify(config),...scope,actionKey,old.label,old.kind,old.config_json).run()}catch(error){return json({error:String(error).includes("growth_menu_cycle")?"growth_menu_cycle":"growth_action_dependency_changed"},409)}
   if(!Number(result.meta.changes||0))return json({error:"growth_configuration_changed_reload"},409);
   await audit(db,session,"growth.action.updated",row.id);
   return json({ok:true});
  }
  const id=crypto.randomUUID();
  let result;try{result=await db.prepare(`INSERT OR IGNORE INTO growth_actions(id,customer_id,assistant_id,campaign_id,action_key,label,kind,config_json,created_at)
    SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.id=? AND g.customer_id=? AND g.assistant_id=? AND g.status IN ('draft','paused'))`).bind(id,...scope,actionKey,label,kind,JSON.stringify(config),now(),scope[2],scope[0],scope[1]).run()}catch(error){return json({error:String(error).includes("growth_menu_cycle")?"growth_menu_cycle":"growth_action_dependency_changed"},409)}
  if(!Number(result.meta.changes||0))return json({error:"growth_action_key_conflict"},409);
  return json({id},201);
 }
 if(path[4]==="welcome"&&path.length===5&&request.method==="DELETE"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  if((await request.json<any>().catch(()=>null))?.confirmed!==true)return json({error:"growth_confirmation_required"},400);
  const result=await db.batch([
   db.prepare(`UPDATE growth_campaign_settings SET welcome_content_id=NULL,welcome_action_keys_json='[]',fallback_text='',updated_at=?
    WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.id=growth_campaign_settings.campaign_id AND g.customer_id=growth_campaign_settings.customer_id AND g.assistant_id=growth_campaign_settings.assistant_id AND g.status IN ('draft','paused'))`).bind(now(),...scope),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,?,'growth.welcome.cleared','growth_campaign',?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,customerId,row.id,now())
  ]);
  return Number(result[0]?.meta.changes||0)?json({ok:true}):json({error:"campaign_must_be_paused"},409);
 }
 if(path[4]==="welcome"&&path.length===5&&request.method==="PATCH"){
  const body=await request.json<any>().catch(()=>null),mode=body?.mode as GrowthMode,keys=body?.actionKeys;
  if(!validId(body?.contentId)||!["reply","callback","deep_link"].includes(mode)||!Array.isArray(keys)||keys.length>8||keys.some(k=>typeof k!=="string"||!keyPattern.test(k))||new Set(keys).size!==keys.length)return json({error:"invalid_growth_welcome"},400);
  const content=await db.prepare("SELECT id,kind,text,telegram_file_id FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND studio_archived_at IS NULL AND (kind='text' OR source_bot_id=?)").bind(...scope,body.contentId,row.verified_bot_id??"").first<any>();
  if(!content)return json({error:"growth_content_not_found"},404);
  const actions: {key:string;label:string;url?:string}[]=[];
  for(const key of keys){
   const action=await db.prepare("SELECT action_key,label,kind,config_json FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_key=?").bind(...scope,key).first<any>();
   if(!action)return json({error:"growth_action_not_found"},404);
   let url:string|undefined; if(action.kind==="url"){try{url=String(JSON.parse(action.config_json||"{}").url||"")||undefined}catch{}}
   actions.push({key:action.action_key,label:action.label,url});
  }
  const fallback=str(body.fallbackText,4096);
  try{const markup=actions.length?growthActionMarkup(mode,row.verified_bot_username||"ExampleBot",actions):undefined;
    growthTelegramPayload("123",{kind:content.kind,text:content.text,fileId:content.telegram_file_id},markup);
  }catch{return json({error:"invalid_growth_welcome"},400)}
  const old=body.expected;
  if(!old||typeof old.welcome_mode!=="string"||typeof old.welcome_action_keys_json!=="string"||typeof old.fallback_text!=="string")return json({error:"growth_configuration_changed_reload"},409);
  let changed;try{changed=await db.prepare(`UPDATE growth_campaign_settings SET welcome_content_id=?,welcome_mode=?,welcome_action_keys_json=?,fallback_text=?,updated_at=?
    WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND welcome_content_id IS ? AND welcome_mode=? AND welcome_action_keys_json=? AND fallback_text=?
    AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.customer_id=growth_campaign_settings.customer_id AND g.assistant_id=growth_campaign_settings.assistant_id AND g.id=growth_campaign_settings.campaign_id AND g.status IN ('draft','paused'))`)
   .bind(content.id,mode,JSON.stringify(keys),fallback,now(),...scope,old.welcome_content_id??null,old.welcome_mode,old.welcome_action_keys_json,old.fallback_text).run()}catch{return json({error:"growth_action_dependency_changed"},409)}
  if(!Number(changed.meta.changes||0))return json({error:"growth_configuration_changed_reload"},409);
  await audit(db,session,"growth.welcome.updated",row.id);
  return json({ok:true});
 }
 return json({error:"growth_action_unavailable"},404);
}

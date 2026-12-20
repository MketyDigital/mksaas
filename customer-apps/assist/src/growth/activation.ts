import { growthEnabled } from "./policy.ts";
import { approvalKind } from "./vip-config.ts";
import { growthActionMarkup, growthTelegramPayload, normalizeGrowthAdminUrl } from "./telegram.ts";
type Session={customerId:string;userId:string;role:"owner"|"admin"|"member"};
type Deps={getToken:(id:string)=>Promise<string|null>;register:(id:string,token:string)=>Promise<boolean>;verify:(token:string,ids:{general:string;vip:string;studio?:string|null})=>Promise<{botId:string;username:string}>};
const now=()=>Math.floor(Date.now()/1000);
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"cache-control":"no-store"}});
const invite=/^https:\/\/t\.me\/(?:\+|joinchat\/)[A-Za-z0-9_-]{5,128}$/;
export function activationAttested(body:any){
 return body?.protectedLinksConfirmed===true&&body?.generalRequestsConfirmed===true&&body?.resumeScheduledConfirmed===true;
}
export function activationConfigReady(row:any){
 return Boolean(row.verified_at&&row.verified_bot_id&&row.welcome_content_id&&Number(row.auto_approve)===1&&
 row.vip_link_verified_at&&row.vip_link_bot_id===row.verified_bot_id&&
 // General link can be supplied by the owner; actual admission is based on a channel join request.
 // If bot-managed verification exists it must match the selected bot.
 ((row.general_link_verified_at==null&&row.general_link_bot_id==null)||(row.general_link_verified_at&&row.general_link_bot_id===row.verified_bot_id))&&
 invite.test(String(row.general_invite_url??""))&&invite.test(String(row.vip_invite_url??"")));
}
export async function handleGrowthActivationApi(request:Request,db:D1Database,session:Session,row:any,path:string[],deps:Deps):Promise<Response|null>{
 const action=path[4];
 if(path.length!==5||!["activate","pause"].includes(action))return null;
 if(request.method!=="POST")return json({error:"method_not_allowed"},405);
 if(session.customerId!==row.customer_id||!["owner","admin"].includes(session.role))return json({error:"forbidden"},403);
 const scope=[session.customerId,String(row.assistant_id),String(row.id)];
 const audit=(name:string,at:number)=>db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,? ,?,'growth_campaign',?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,scope[0],name,scope[2],at);
 if(action==="pause"){
  const at=now(),result=await db.batch([
   db.prepare("UPDATE growth_campaigns SET status='paused',updated_at=? WHERE customer_id=? AND assistant_id=? AND id=? AND status='active'").bind(at,...scope),
   audit("growth.campaign.paused",at)
  ]);
  return Number(result[0]?.meta.changes||0)?json({ok:true,status:"paused"}):json({error:"growth_campaign_not_active"},409);
 }
 if(session.role!=="owner")return json({error:"owner_required"},403);
 if(!["draft","paused"].includes(row.status))return json({error:"growth_campaign_not_editable"},409);
 const body=await request.json<any>().catch(()=>null);
 if(!activationAttested(body))return json({error:"growth_activation_attestation_required"},400);
 // This option records the owner's existing website/ad permission, not a new
 // Telegram consent interaction. Only a verified, dedicated acquisition link
 // can correlate a new channel join to that source.
 const websiteOnly=body?.websiteOnlyAcquisition===true?1:body?.websiteOnlyAcquisition===false?0:null;
 if(websiteOnly===1&&(row.acquisition_mode!=="channel_first"||!row.general_link_verified_at||row.general_link_bot_id!==row.verified_bot_id))return json({error:"growth_website_acquisition_link_required"},409);
 if(!await growthEnabled(db,scope[0],scope[1]))return json({error:"growth_not_enabled"},403);
 if(!activationConfigReady(row))return json({error:"growth_activation_configuration_incomplete"},409);
 const content=await db.prepare("SELECT kind,text,telegram_file_id,entities_json FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND (kind='text' OR source_bot_id=?)").bind(...scope,row.welcome_content_id,row.verified_bot_id).first<any>();
 if(!content)return json({error:"growth_welcome_unavailable"},409);
 try{
  const keys=JSON.parse(row.welcome_action_keys_json||"[]");
  if(!Array.isArray(keys)||keys.length>8)throw Error("invalid_actions");
  const choices=[];
  for(const key of keys){
   const a=await db.prepare("SELECT action_key,label,kind,config_json FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_key=?").bind(...scope,key).first<any>();
   if(!a)throw Error("missing_action");
   choices.push({key:a.action_key,label:a.label,url:a.kind==="url"?normalizeGrowthAdminUrl(String(JSON.parse(a.config_json||"{}").url||"")):undefined});
  }
  growthTelegramPayload("123",{kind:content.kind,text:content.text,fileId:content.telegram_file_id??undefined,entities:JSON.parse(content.entities_json||"[]")},choices.length?growthActionMarkup(row.welcome_mode,row.verified_bot_username,choices):undefined);
 }catch{return json({error:"growth_welcome_invalid"},409)}
 const methods=await db.prepare("SELECT kind FROM growth_vip_methods WHERE customer_id=? AND assistant_id=? AND campaign_id=? LIMIT 31").bind(...scope).all<any>();
 if(methods.results?.length){
  const settings=await db.prepare("SELECT approvals_enabled,allowed_kinds_json FROM human_operations_settings WHERE customer_id=? AND assistant_id=?").bind(scope[0],scope[1]).first<any>();
  let allowed:string[]=[];try{allowed=JSON.parse(settings?.allowed_kinds_json||"[]")}catch{}
  if(Number(settings?.approvals_enabled)!==1||methods.results.some(m=>!allowed.includes(approvalKind(m.kind))))return json({error:"growth_human_approvals_required"},409);
 }
 const token=await deps.getToken(scope[1]);if(!token)return json({error:"growth_bot_unavailable"},409);
 let verified;try{verified=await deps.verify(token,{general:row.general_chat_id,vip:row.vip_chat_id,studio:row.studio_chat_id})}catch{return json({error:"growth_channel_verification_failed"},409)}
 if(verified.botId!==row.verified_bot_id||!await deps.register(scope[1],token))return json({error:"growth_bot_or_webhook_changed"},409);
 const at=now();
 try{
  const result=await db.batch([
   db.prepare(`UPDATE growth_campaigns SET status='active',updated_at=?,consent_source=CASE WHEN ?=1 THEN COALESCE(NULLIF(consent_source,''),'Website/ad opt-in (owner confirmed)') ELSE consent_source END WHERE customer_id=? AND assistant_id=? AND id=? AND status=? AND auto_approve=1
    AND general_chat_id=? AND vip_chat_id=? AND studio_chat_id IS ? AND general_invite_url=? AND vip_invite_url=?
    AND EXISTS(SELECT 1 FROM growth_assistant_policies p JOIN feature_policy fp ON fp.customer_id=p.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
     JOIN assistants a ON a.id=p.assistant_id AND a.customer_id=p.customer_id AND a.status='active' AND a.automation_paused=0
     JOIN customers c ON c.id=p.customer_id AND c.status='active' AND c.automation_paused=0
     JOIN assistant_channels ch ON ch.customer_id=p.customer_id AND ch.assistant_id=p.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=?
     WHERE p.customer_id=growth_campaigns.customer_id AND p.assistant_id=growth_campaigns.assistant_id AND p.enabled=1)
    AND EXISTS(SELECT 1 FROM growth_campaign_settings s WHERE s.campaign_id=growth_campaigns.id AND s.customer_id=growth_campaigns.customer_id AND s.assistant_id=growth_campaigns.assistant_id
      AND s.verified_bot_id=? AND s.verified_at=? AND s.general_link_bot_id IS ? AND s.vip_link_bot_id=? AND s.general_link_verified_at IS ? AND s.vip_link_verified_at=?
      AND s.welcome_content_id=? AND s.welcome_mode=? AND s.welcome_action_keys_json IS ? AND s.fallback_text IS ?)
    AND NOT EXISTS(SELECT 1 FROM growth_vip_methods m WHERE m.customer_id=growth_campaigns.customer_id AND m.assistant_id=growth_campaigns.assistant_id AND m.campaign_id=growth_campaigns.id
      AND NOT EXISTS(SELECT 1 FROM human_operations_settings hs WHERE hs.customer_id=m.customer_id AND hs.assistant_id=m.assistant_id AND hs.approvals_enabled=1 AND EXISTS(SELECT 1 FROM json_each(hs.allowed_kinds_json) j WHERE j.value=CASE m.kind WHEN 'partner_signup' THEN 'verify_partner_signup' WHEN 'retag' THEN 'verify_partner_signup' WHEN 'verified_purchase' THEN 'verify_payment' ELSE 'custom' END)))`).bind(at,websiteOnly,...scope,row.status,row.general_chat_id,row.vip_chat_id,row.studio_chat_id??null,row.general_invite_url,row.vip_invite_url,verified.botId,verified.botId,row.verified_at,row.general_link_bot_id??null,verified.botId,row.general_link_verified_at??null,row.vip_link_verified_at,row.welcome_content_id,row.welcome_mode,row.welcome_action_keys_json??null,row.fallback_text??null),
   audit("growth.campaign.activated",at),
   db.prepare("UPDATE growth_campaign_settings SET verified_at=?,verified_bot_username=?,activated_at=?,activated_by_user_id=?,protected_links_attested_at=?,updated_at=?,external_consent_enabled=COALESCE(?,external_consent_enabled),consent_attested_at=CASE WHEN ?=1 THEN ? WHEN ?=0 THEN NULL ELSE consent_attested_at END,consent_attested_by=CASE WHEN ?=1 THEN ? WHEN ?=0 THEN NULL ELSE consent_attested_by END WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND changes()>0").bind(at,verified.username,at,session.userId,at,at,websiteOnly,websiteOnly,at,websiteOnly,websiteOnly,session.userId,websiteOnly,...scope)
  ]);
  if(!Number(result[0]?.meta.changes||0))return json({error:"growth_activation_state_changed"},409);
 }catch{return json({error:"growth_activation_conflict"},409)}
 return json({ok:true,status:"active"});
}

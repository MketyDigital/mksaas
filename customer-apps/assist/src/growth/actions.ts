import {observeGrowthLifecycleSafely} from "./analytics-lifecycle.ts";
import { resolveAnalyticsSourceCampaign } from "./analytics-observations.ts";
import { enrollGrowthContact } from "./schedule-config.ts";
import { growthEnabled } from "./policy.ts";
import { growthTelegramCall } from "./config.ts";
import { ACTIVE_CAMPAIGN_SQL, actionMarkup, growthVipMenuMembership, growthTelegramOutcome, telegramMembership, growthWelcomeChannelMarkup } from "./acquisition.ts";
import { growthProofCommand, growthDirectResourceUrl, growthResourceButtonUrl, normalizeGrowthResourceLink, isVipTemplateWelcome, growthStartAction, growthCallbackAction, growthStartLink, growthTelegramPayload, normalizeGrowthAdminUrl, growthActionMarkup } from "./telegram.ts";

const now=()=>Math.floor(Date.now()/1000);
const validId=(value:unknown)=>/^\d{1,20}$/.test(String(value??""));
type Deps={token:string;analyticsEnabled?:boolean;call?:typeof growthTelegramCall;canInteract?:(userId:string,chatId:string)=>Promise<boolean>;onHuman?:(chatId:string,userId:string)=>Promise<boolean>;onVip?:(row:any,methodId:string,chatId:string,userId:string)=>Promise<boolean>};
export function isGrowthOptOut(text:string):boolean{
 return /^(?:\/stop|stop|unsubscribe|stop (?:promotions|promotional messages|marketing|reminders|follow-?ups)|unsubscribe (?:promotions|marketing|reminders|follow-?ups)|no (?:promotions|follow-?ups))\s*[.!]?$/i.test(text.trim());
}
export function isGrowthOnlyOptOut(text:string):boolean{
 return /^(?:\/stop|stop|unsubscribe|stop (?:promotions|promotional messages|marketing)|unsubscribe (?:promotions|marketing)|no promotions)\s*[.!]?$/i.test(text.trim());
}
export async function withdrawGrowthConsent(db:D1Database,customerId:string,assistantId:string,message:any):Promise<boolean>{
 if(message?.chat?.type!=="private"||message?.from?.is_bot||message.business_connection_id||!validId(message.from?.id)||!Number.isSafeInteger(message.date))return false;
 const at=Number(message.date),userId=String(message.from.id);
 const result=await db.prepare("UPDATE growth_contacts SET consent_state='withdrawn',consent_source='telegram_opt_out',consent_at=?,updated_at=? WHERE customer_id=? AND assistant_id=? AND telegram_user_id=? AND (consent_at IS NULL OR consent_at<=?)").bind(at,now(),customerId,assistantId,userId,at).run();
 return Number(result.meta.changes||0)>0;
}
const FIND_ACTION=`SELECT ga.*,g.acquisition_mode,g.general_chat_id,g.vip_chat_id,g.general_invite_url,g.admin_chat_url,g.name AS campaign_name,
 s.verified_bot_username,s.verified_bot_id,s.welcome_mode,s.welcome_action_keys_json,EXISTS(SELECT 1 FROM growth_actions menu JOIN json_each(CASE WHEN json_valid(s.welcome_action_keys_json) THEN s.welcome_action_keys_json ELSE '[]' END) selected ON selected.value=menu.action_key WHERE menu.customer_id=g.customer_id AND menu.assistant_id=g.assistant_id AND menu.campaign_id=g.id AND menu.kind='menu') AS welcome_has_menu,ct.id AS contact_id,ct.first_name,ct.reachability,ct.private_chat_id,ct.consent_state
 FROM growth_actions ga
 JOIN growth_campaigns g ON g.id=ga.campaign_id AND g.customer_id=ga.customer_id AND g.assistant_id=ga.assistant_id AND g.status='active'
 JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.verified_at IS NOT NULL
 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
 JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
 JOIN feature_policy fp ON fp.customer_id=g.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
 JOIN customers c ON c.id=g.customer_id AND c.status='active' AND c.automation_paused=0
 JOIN assistants a ON a.id=g.assistant_id AND a.customer_id=g.customer_id AND a.status='active' AND a.automation_paused=0
 LEFT JOIN growth_contacts ct ON ct.customer_id=g.customer_id AND ct.assistant_id=g.assistant_id AND ct.campaign_id=g.id AND ct.telegram_user_id=?
 WHERE ga.customer_id=? AND ga.assistant_id=?`;

async function findAction(db:D1Database,customerId:string,assistantId:string,userId:string,key:string|null,label:string|null){
 const filter=key?" AND ga.action_key=?":" AND ga.label=? AND ct.id IS NOT NULL AND s.welcome_mode='reply' AND (EXISTS(SELECT 1 FROM json_each(s.welcome_action_keys_json) WHERE value=ga.action_key) OR (ga.kind='vip' AND (ga.action_key LIKE 'tplyes_%' OR ga.action_key LIKE 'tplno_%') AND EXISTS(SELECT 1 FROM growth_actions parent JOIN json_each(parent.config_json,'$.actionKeys') child ON child.value=ga.action_key WHERE parent.customer_id=ga.customer_id AND parent.assistant_id=ga.assistant_id AND parent.campaign_id=ga.campaign_id AND parent.kind='menu' AND parent.action_key LIKE 'tplvip_%' AND EXISTS(SELECT 1 FROM json_each(s.welcome_action_keys_json) WHERE value=parent.action_key))))";
 const rows=await db.prepare(FIND_ACTION+filter+" LIMIT 2").bind(userId,customerId,assistantId,key??label).all<any>();
 return rows.results?.length===1?rows.results[0]:null;
}

/** Read-only gate: ordinary owner traffic must not enter the Growth mutation path. */
export async function isExplicitOwnerGrowthInteraction(db:D1Database,customerId:string,assistantId:string,message:any):Promise<boolean>{
 if(message?.chat?.type!=="private"||message?.business_connection_id||message?.from?.is_bot||!validId(message?.from?.id)||!validId(message?.chat?.id))return false;
 const text=String(message.text??"").trim(),userId=String(message.from.id),chatId=String(message.chat.id);
 const key=growthStartAction(text);
 if(key)return Boolean((await findAction(db,customerId,assistantId,userId,key,null))?.contact_id);
 const named=/^\/start gs_([a-f0-9]{32})$/.exec(text)?.[1];
 const campaignKey=named?await resolveAnalyticsSourceCampaign(db,customerId,assistantId,named):/^\/start (?:gc|gf|gu)_([A-Za-z0-9_-]{1,48})$/.exec(text)?.[1];
 if(campaignKey)return Boolean(await db.prepare(ACTIVE_CAMPAIGN_SQL+" AND g.customer_id=? AND g.assistant_id=? AND g.id=? LIMIT 1").bind(customerId,assistantId,campaignKey).first());
 // A replacement campaign has no old contact row after a hard delete.
 // Let explicit /start reach the normal membership and interaction checks.
 if(text==="/start"){
  const rows=await db.prepare(ACTIVE_CAMPAIGN_SQL+" AND g.customer_id=? AND g.assistant_id=? LIMIT 2").bind(customerId,assistantId).all<any>();
  return rows.results?.length===1;
 }
 if(/^\/subscribe(?:\s+[A-Za-z0-9_-]{1,48})?$/i.test(text)||["Get campaign updates","Join Free Channel + updates","Join Free Channel"].includes(text)||isGrowthOptOut(text)){
  return Boolean(await db.prepare(ACTIVE_CAMPAIGN_SQL+" AND g.customer_id=? AND g.assistant_id=? AND EXISTS(SELECT 1 FROM growth_contacts ct WHERE ct.customer_id=g.customer_id AND ct.assistant_id=g.assistant_id AND ct.campaign_id=g.id AND ct.telegram_user_id=?) LIMIT 1").bind(customerId,assistantId,userId).first());
 }
 if(Array.isArray(message.photo)&&message.photo.length||growthProofCommand(text)||/^\/(?:verify|cancelvip)(?:\s|$)/i.test(text)){
  return Boolean(await db.prepare(`SELECT 1 FROM growth_vip_applications app JOIN growth_contacts ct ON ct.id=app.contact_id AND ct.customer_id=app.customer_id AND ct.assistant_id=app.assistant_id AND ct.campaign_id=app.campaign_id
   WHERE app.customer_id=? AND app.assistant_id=? AND ct.telegram_user_id=? AND ct.private_chat_id=? AND ct.reachability='eligible' AND app.status IN ('awaiting_evidence','capturing','evidence_ready','review') AND app.expires_at>? LIMIT 1`).bind(customerId,assistantId,userId,chatId,now()).first());
 }
 return Boolean(text&&await findAction(db,customerId,assistantId,userId,null,text));
}

function mainMenuButton(row:any){
 if(isVipTemplateWelcome(row))return null;
 const username=String(row.verified_bot_username||""),id=String(row.campaign_id||row.id||"");
 if(!/^[A-Za-z0-9_]{5,32}$/.test(username)||!/^[A-Za-z0-9_-]{1,48}$/.test(id))return null;
 return {text:"Main Menu",url:"https://t.me/"+username+"?start=gc_"+id};
}
/** A real private inbound event establishes messaging access, never marketing consent. */
export async function observeGrowthPrivateMessage(db:D1Database,customerId:string,assistantId:string,message:any,updateId:string,optOut=false):Promise<boolean>{
 if(message?.chat?.type!=="private"||message?.from?.is_bot||message.business_connection_id||
    !validId(message.from?.id)||!validId(message.chat.id)||!Number.isSafeInteger(message.date)||!Number.isSafeInteger(Number(updateId)))return false;
 const at=Number(message.date),event=Number(updateId),userId=String(message.from.id),chatId=String(message.chat.id),timestamp=now();
 const result=await db.prepare(`UPDATE growth_contacts SET private_chat_id=?,reachability='eligible',last_private_inbound_at=?,reachability_at=?,reachability_event_id=?,updated_at=?,first_name=COALESCE(NULLIF(?,''),first_name),
 consent_state=CASE WHEN ?=1 THEN 'withdrawn' ELSE consent_state END,
 consent_at=CASE WHEN ?=1 THEN ? ELSE consent_at END,
 consent_source=CASE WHEN ?=1 THEN 'telegram_opt_out' ELSE consent_source END
 WHERE customer_id=? AND assistant_id=? AND telegram_user_id=?
 AND (reachability_at<? OR (reachability_at=? AND reachability_event_id<?))
 AND campaign_id IN (SELECT g.id FROM growth_campaigns g JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id
 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
 WHERE g.customer_id=? AND g.assistant_id=? AND g.status IN ('active','paused') AND s.verified_at IS NOT NULL)`)
 .bind(chatId,at,at,event,timestamp,String(message.from.first_name??'').slice(0,120),optOut?1:0,optOut?1:0,at,optOut?1:0,customerId,assistantId,userId,at,at,event,customerId,assistantId).run();
 return Number(result.meta.changes||0)>0;
}

/** Explicit first-party subscription. Starting the bot or joining a channel alone never grants consent. */
export async function handleGrowthSubscription(db:D1Database,customerId:string,assistantId:string,message:any,updateId:string,deps:Deps):Promise<boolean>{
 const text=String(message?.text??"").trim();
 const match=/^\/start gu_([A-Za-z0-9_-]{1,48})$/.exec(text)||/^\/subscribe(?:\s+([A-Za-z0-9_-]{1,48}))?$/i.exec(text)||(["Get campaign updates","Join Free Channel + updates"].includes(text)?[text,undefined]:null);
 if(!match||message?.chat?.type!=="private"||message?.business_connection_id||message?.from?.is_bot||!validId(message?.from?.id)||!validId(message?.chat?.id)||!Number.isSafeInteger(message.date)||!/^\d{1,16}$/.test(updateId)||!Number.isSafeInteger(Number(updateId)))return false;
 const userId=String(message.from.id),chatId=String(message.chat.id),at=Number(message.date),stamp=now(),event=Number(updateId);
 if(at>stamp+60)return true;
 const campaigns=await db.prepare(ACTIVE_CAMPAIGN_SQL+" AND g.customer_id=? AND g.assistant_id=? AND (? IS NULL OR g.id=?) AND EXISTS(SELECT 1 FROM growth_contacts ct WHERE ct.customer_id=g.customer_id AND ct.assistant_id=g.assistant_id AND ct.campaign_id=g.id AND ct.telegram_user_id=?) LIMIT 2").bind(customerId,assistantId,match[1]??null,match[1]??null,userId).all<any>();
 if(!campaigns.results?.length)return false;
 if(deps.canInteract&&!await deps.canInteract(userId,chatId))return true;
 const call=deps.call??growthTelegramCall;
 if(campaigns.results.length!==1){
  await call(deps.token,"sendMessage",{chat_id:chatId,text:"Choose the Join Free Channel link in the welcome message for the specific campaign, or ask the team."});return true;
 }
 const campaign=campaigns.results[0];
 // An explicit newer command can restore marketing consent; an older command must never undo withdrawal.
 const result=await db.prepare("UPDATE growth_contacts SET private_chat_id=?,reachability='eligible',last_private_inbound_at=?,reachability_at=?,reachability_event_id=?,consent_state='granted',consent_source='telegram_explicit_subscribe',consent_at=?,updated_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND telegram_user_id=? AND (consent_at IS NULL OR consent_at<?) AND (reachability_at<? OR (reachability_at=? AND reachability_event_id<?)) AND campaign_id IN (SELECT g.id FROM growth_campaigns g JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.verified_at IS NOT NULL JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1 JOIN feature_policy fp ON fp.customer_id=g.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id JOIN assistants a ON a.id=g.assistant_id AND a.customer_id=g.customer_id AND a.status='active' AND a.automation_paused=0 JOIN customers c ON c.id=g.customer_id AND c.status='active' AND c.automation_paused=0 WHERE g.customer_id=? AND g.assistant_id=? AND g.status='active')").bind(chatId,at,at,event,at,stamp,customerId,assistantId,campaign.id,userId,at,at,at,event,customerId,assistantId).run();
 if(Number(result.meta.changes||0)){
  const link=String(campaign.general_invite_url||"");
  const menu=mainMenuButton(campaign);
  const markup=/^https:\/\/t\.me\/(?:\+|joinchat\/)[A-Za-z0-9_-]{5,128}$/.test(link)?{inline_keyboard:[[{text:"Open Free Channel",url:link}],...(menu?[[menu]]:[])]}:menu?{inline_keyboard:[[menu]]}:undefined;
  await call(deps.token,"sendMessage",{chat_id:chatId,text:markup?"Open our free channel below.":"Welcome back.",...(markup?{reply_markup:markup}:{})});
 }
 return true;
}

async function claim(db:D1Database,row:any,contactId:string,updateId:string){
 const id=crypto.randomUUID(),at=now();
 const result=await db.prepare(`INSERT OR IGNORE INTO growth_action_events(id,customer_id,assistant_id,campaign_id,contact_id,action_id,telegram_update_id,status,created_at,updated_at)
 SELECT ?,ga.customer_id,ga.assistant_id,ga.campaign_id,ct.id,ga.id,?,'processing',?,?
 FROM growth_actions ga JOIN (${ACTIVE_CAMPAIGN_SQL}) g ON g.id=ga.campaign_id AND g.customer_id=ga.customer_id AND g.assistant_id=ga.assistant_id
 JOIN growth_contacts ct ON ct.customer_id=ga.customer_id AND ct.assistant_id=ga.assistant_id AND ct.campaign_id=ga.campaign_id AND ct.id=?
 WHERE ga.customer_id=? AND ga.assistant_id=? AND ga.campaign_id=? AND ga.id=? AND ga.label=? AND ga.kind=? AND ga.config_json=? AND g.verified_bot_id=?`).bind(id,updateId,at,at,contactId,row.customer_id,row.assistant_id,row.campaign_id,row.id,row.label,row.kind,row.config_json,row.verified_bot_id).run();
 return Number(result.meta.changes||0)>0?id:null;
}
async function claimContentRevision(db:D1Database,row:any,id:string,chatId:string,content:any,resource:any){
 const bytes=new TextEncoder().encode(JSON.stringify([row.verified_bot_id,chatId,content.kind,content.text,content.telegram_file_id,content.entities_json,resource??null]));
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");
 const claim=await db.prepare("UPDATE OR IGNORE growth_action_events SET content_revision=? WHERE id=? AND customer_id=? AND assistant_id=? AND status='processing'")
  .bind(digest,id,row.customer_id,row.assistant_id).run();
 if(Number(claim.meta.changes||0))return {claimed:true,previous:null};
 const previous=await db.prepare("SELECT status,telegram_message_id FROM growth_action_events WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND contact_id=? AND action_id=? AND content_revision=? AND status IN ('processing','sent','unknown') LIMIT 1")
  .bind(row.customer_id,row.assistant_id,row.campaign_id,row.contact_id,row.id,digest).first<any>();
 return {claimed:false,previous};
}
async function finishContent(db:D1Database,row:any,id:string,status:string,messageId:unknown){
 const message=Number(messageId);
 await db.prepare("UPDATE growth_action_events SET status=?,telegram_message_id=?,updated_at=? WHERE id=? AND customer_id=? AND assistant_id=? AND status='processing'")
  .bind(status,status==="sent"&&Number.isSafeInteger(message)&&message>0?message:null,now(),id,row.customer_id,row.assistant_id).run();
}
async function finish(db:D1Database,row:any,id:string,status:string){
 await db.prepare("UPDATE growth_action_events SET status=?,updated_at=? WHERE id=? AND customer_id=? AND assistant_id=? AND status='processing'")
  .bind(status,now(),id,row.customer_id,row.assistant_id).run();
}

export async function ensureVipTemplateCommands(row:any,chatId:string,deps:Deps){
 if(!isVipTemplateWelcome(row))return;
 const call=deps.call??growthTelegramCall;
    // Chat-scoped commands leave other users and other campaigns' menus untouched.
    try{
     const scope={type:"chat",chat_id:Number(chatId)},commands=[{command:"proof",description:"Submit Verification Proof"}];
     if(row.admin_chat_url){try{normalizeGrowthAdminUrl(String(row.admin_chat_url));commands.push({command:"admin",description:"Contact Admin"})}catch{}}
     const scoped=await call(deps.token,"getMyCommands",{scope});
     const defaults=scoped.ok&&Array.isArray(scoped.result)&&scoped.result.length?scoped:await call(deps.token,"getMyCommands",{});
     if(defaults.ok&&Array.isArray(defaults.result)){
      const retained=defaults.result.filter((x:any)=>x?.command!=="proof"&&x?.command!=="admin");
      const desired=[...commands,...retained];if(desired.length<=100&&JSON.stringify(scoped.result)!==JSON.stringify(desired))await call(deps.token,"setMyCommands",{scope,commands:desired});
     }
    }catch{}

}

async function execute(db:D1Database,row:any,chatId:string,userId:string,updateId:string,deps:Deps):Promise<boolean>{
 if(!row.contact_id||!await growthEnabled(db,row.customer_id,row.assistant_id))return false;
 if(deps.canInteract&&!await deps.canInteract(userId,chatId))return true;
 if(!["content","url","ai","human","sequence","vip","menu"].includes(row.kind))return false;
 const claimed=await claim(db,row,row.contact_id,updateId);if(!claimed)return true;
 if(deps.analyticsEnabled)await observeGrowthLifecycleSafely(db,row,"action_received",claimed,now(),String(row.id));
 let config:any={};try{config=JSON.parse(row.config_json||"{}")}catch{}
 const call=deps.call??growthTelegramCall;
 try{
  const templateAction=String(row.action_key).startsWith("tpl")&&isVipTemplateWelcome(row);
  const membership=(templateAction||row.kind==="content"&&isVipTemplateWelcome(row))?await growthVipMenuMembership(db,row,userId,deps.token,call):null;
  if(templateAction&&/^tpl(?:vip|yes|no)_/.test(row.action_key)&&membership!==null&&membership!=="left"){
   const markup=await actionMarkup(db,row,false,membership);
   if(markup?.inline_keyboard&&row.welcome_mode==="reply")await call(deps.token,"sendMessage",{chat_id:chatId,text:"Your menu has been updated.",reply_markup:{remove_keyboard:true}});
   const text=membership==="joined"?"You are already a VIP member.":"We could not verify your VIP membership right now. Please try again shortly.";
   await call(deps.token,"sendMessage",{chat_id:chatId,text,...(markup?{reply_markup:markup}:{})});
   await finish(db,row,claimed,"handled");return true;
  }
  if(String(row.action_key).startsWith('tpl'))await ensureVipTemplateCommands(row,chatId,deps);
  if(row.kind==="vip"){
   const handled=await deps.onVip?.(row,String(config.methodId??""),chatId,userId);
   await finish(db,row,claimed,handled?"handled":"failed");
   if(!handled)await call(deps.token,"sendMessage",{chat_id:chatId,text:"VIP verification is unavailable right now. Please try again or contact our team."});
   return true;
  }
  if(row.kind==="human"){
   const handled=await deps.onHuman?.(chatId,userId);
   if(!handled){await finish(db,row,claimed,"failed");return false}
   await finish(db,row,claimed,"handled");return true;
  }
  let payload;
  // Optional menu text is configured on each action; never inject a generic extra message.
  const sendMenuPrompt=async()=>{
   const text=typeof config.menuPrompt==="string"?config.menuPrompt.trim():"";
   if(!text)return;
   const markup=await actionMarkup(db,row,false,membership);
   if(markup)await call(deps.token,"sendMessage",{chat_id:chatId,text,reply_markup:markup});
  };
  if(row.kind==="menu"){
   await sendMenuPrompt();
   const keys=config.actionKeys;
   if(!Array.isArray(keys)||keys.length<1||keys.length>8)throw Error("invalid_menu");
   const result=await db.prepare("SELECT action_key,label,kind,config_json FROM growth_actions WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND action_key IN ("+keys.map(()=>"?").join(",")+")").bind(row.customer_id,row.assistant_id,row.campaign_id,...keys).all<any>();
   const choices=keys.map((key:string)=>{const a=result.results?.find(x=>x.action_key===key);if(!a)throw Error("menu_action_missing");let url:string|undefined;if(a.kind==="url")url=normalizeGrowthAdminUrl(String(JSON.parse(a.config_json||"{}").url||""));return {key,label:String(a.label),url,directResourceUrl:growthDirectResourceUrl(a)}});
   const markup=growthActionMarkup("callback",row.verified_bot_username,choices) as {inline_keyboard:any[][]};
   const menu=mainMenuButton(row);if(menu)markup.inline_keyboard.push([menu]);
   payload=growthTelegramPayload(chatId,{kind:"text",text:String(config.message||"Choose an option.")},growthWelcomeChannelMarkup(row,markup,true),row.first_name??null);
  }else if(row.kind==="sequence"){
   const enrolled=await enrollGrowthContact(db,{customerId:row.customer_id,assistantId:row.assistant_id,campaignId:row.campaign_id,contactId:row.contact_id},String(config.sequenceKey??""),Number(config.sequenceVersion));
   payload=growthTelegramPayload(chatId,{kind:"text",text:enrolled?"You’re all set.":"This sequence is not available for your account right now."});
  }else if(row.kind==="content"){
   const direct=growthDirectResourceUrl(row);
   // Old callback/deep links may still invoke a resource-only action. Present the
   // destination without sending its previously attached content or touching VIP state.
   if(direct){
    const response=await call(deps.token,"sendMessage",{chat_id:chatId,text:row.label,reply_markup:{inline_keyboard:[[{text:row.label,url:direct}]]}});
    const outcome=growthTelegramOutcome(response);
    await finish(db,row,claimed,outcome==="sent"?"sent":outcome==="unknown"?"unknown":"failed");return true;
   }
   const content=await db.prepare("SELECT kind,text,telegram_file_id,entities_json FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND studio_archived_at IS NULL AND (kind='text' OR source_bot_id=?)")
    .bind(row.customer_id,row.assistant_id,row.campaign_id,String(config.contentId??""),row.verified_bot_id).first<any>();
   if(!content){const unavailable=await call(deps.token,"sendMessage",{chat_id:chatId,text:"This content is no longer available."});await finish(db,row,claimed,growthTelegramOutcome(unavailable)==="sent"?"sent":"failed");return true}
   const resource=normalizeGrowthResourceLink(config.resourceLink?.url,config.resourceLink?.label),resourceUrl=resource?growthResourceButtonUrl(row,resource.url):null,menu=mainMenuButton(row);
   // Carry the current inline welcome menu on the content itself. A reply keyboard
   // is already persistent; retain the existing resource/Main Menu fallback for it.
   let follow:any;
   try{
    const current=await actionMarkup(db,row,false,membership);
    if(current?.inline_keyboard){
     const buttons=current.inline_keyboard;
     const resourceButton=resource&&!buttons.some((r:any[])=>r.some(b=>b.url===resourceUrl))?[[{text:resource.label,url:resourceUrl}]]:[];
     follow=growthWelcomeChannelMarkup(row,{inline_keyboard:[...resourceButton,...buttons]});
    }
   }catch{/* An invalid or removed welcome action must not block the requested content. */}
   if(config.repeatBehavior!=="resend"){
    const revision=await claimContentRevision(db,row,claimed,chatId,content,resource);
    if(!revision.claimed){
     // Finish the duplicate event before any optional navigation notice. A lost
     // transport acknowledgement must never cause an automatic content resend.
     await finish(db,row,claimed,"handled");
     const previous=Number(revision.previous?.telegram_message_id);
     if(revision.previous?.status==="sent"&&Number.isSafeInteger(previous)&&previous>0)
      await call(deps.token,"sendMessage",{chat_id:chatId,text:"Already sent — tap the quoted message above to view it.",disable_notification:true,reply_parameters:{message_id:previous,allow_sending_without_reply:false},...(follow?{reply_markup:follow}:{})});
     return true;
    }
   }
   await sendMenuPrompt();
   const buttons=[...(resource?[[{text:resource.label,url:resourceUrl}]]:[]),...(menu?[[menu]]:[])];
   payload=growthTelegramPayload(chatId,{kind:content.kind,text:content.text,fileId:content.telegram_file_id??undefined,entities:JSON.parse(content.entities_json||"[]")},follow??growthWelcomeChannelMarkup(row,buttons.length?{inline_keyboard:buttons}:undefined),row.first_name??null);
  }else if(row.kind==="url"){
   const url=normalizeGrowthAdminUrl(String(config.url??row.admin_chat_url??""));
   payload=growthTelegramPayload(chatId,{kind:"text",text:"Use the link below to open the team’s Telegram conversation."},{inline_keyboard:[[{text:row.label,url}]]});
  }else payload=growthTelegramPayload(chatId,{kind:"text",text:"How can I help you? Send your question here."},mainMenuButton(row)?{inline_keyboard:[[mainMenuButton(row)]]}:undefined);
  const response=await call(deps.token,payload.method,payload.body),outcome=growthTelegramOutcome(response);
  const finalStatus=outcome==="sent"?"sent":outcome==="unknown"?"unknown":"failed";
  if(row.kind==="content")await finishContent(db,row,claimed,finalStatus,response.result?.message_id);
  else await finish(db,row,claimed,finalStatus);
  return true;
 }catch{await finish(db,row,claimed,"unknown").catch(()=>undefined);return true}
}

export async function handleGrowthPrivateAction(db:D1Database,customerId:string,assistantId:string,message:any,updateId:string,deps:Deps):Promise<boolean>{
 if(message?.chat?.type!=="private"||message?.from?.is_bot||message.business_connection_id||!validId(message.from?.id)||
   !validId(message.chat.id)||!Number.isSafeInteger(message.date)||!Number.isSafeInteger(Number(updateId)))return false;
 const text=typeof message.text==="string"?message.text.trim():"",userId=String(message.from.id),chatId=String(message.chat.id);
 if(!await growthEnabled(db,customerId,assistantId))return false;
 const optOut=isGrowthOptOut(text);
 const known=await observeGrowthPrivateMessage(db,customerId,assistantId,message,updateId,optOut);
 // The existing reminder/follow-up opt-out path still handles its own commands.
 if(optOut){
  if(known&&/^(?:\/stop|stop|unsubscribe|stop (?:promotions|promotional messages|marketing)|unsubscribe (?:promotions|marketing)|no promotions)\s*[.!]?$/i.test(text)){
   await (deps.call??growthTelegramCall)(deps.token,"sendMessage",{chat_id:chatId,text:"Promotional messages are disabled. You can still ask for assistance here."});return true;
  }
  return false;
 }
 if(!text)return false;
 if(text==="/admin"){
  const rows=await db.prepare(ACTIVE_CAMPAIGN_SQL+" AND g.customer_id=? AND g.assistant_id=? AND EXISTS(SELECT 1 FROM growth_contacts ct WHERE ct.customer_id=g.customer_id AND ct.assistant_id=g.assistant_id AND ct.campaign_id=g.id AND ct.telegram_user_id=?) LIMIT 2").bind(customerId,assistantId,userId).all<any>();
  const campaign=rows.results?.length===1?rows.results[0]:null;
  if(campaign&&isVipTemplateWelcome(campaign)){
   if(deps.canInteract&&!await deps.canInteract(userId,chatId))return false;
   let url:string;try{url=normalizeGrowthAdminUrl(String(campaign.admin_chat_url??""))}catch{return false}
   await (deps.call??growthTelegramCall)(deps.token,"sendMessage",{chat_id:chatId,text:"Contact our team using the link below.",reply_markup:{inline_keyboard:[[{text:"Contact Admin",url}]]}});return true;
  }
 }
 const freeKey=/^\/start gf_([A-Za-z0-9_-]{1,48})$/.exec(text)?.[1];
 if(freeKey||text==="Join Free Channel"){
  const rows=await db.prepare(ACTIVE_CAMPAIGN_SQL+" AND g.customer_id=? AND g.assistant_id=? AND (? IS NULL OR g.id=?) AND EXISTS(SELECT 1 FROM growth_contacts ct WHERE ct.customer_id=g.customer_id AND ct.assistant_id=g.assistant_id AND ct.campaign_id=g.id AND ct.telegram_user_id=?) LIMIT 2").bind(customerId,assistantId,freeKey??null,freeKey??null,userId).all<any>();
  if(rows.results?.length!==1||(deps.canInteract&&!await deps.canInteract(userId,chatId)))return false;
  const campaign=rows.results[0],link=String(campaign.general_invite_url||""),menu=mainMenuButton(campaign);
  // Never distribute the website-only acquisition link to unqualified chats.
  if(Number(campaign.external_consent_enabled)===1&&!await db.prepare("SELECT 1 FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND telegram_user_id=? AND consent_state<>'withdrawn' AND reachability='eligible' AND private_chat_id IS NOT NULL").bind(customerId,assistantId,campaign.id,userId).first()){
   await (deps.call??growthTelegramCall)(deps.token,"sendMessage",{chat_id:chatId,text:"If you have joined already, open the free channel from your Telegram chat list. Otherwise use the invitation provided on our website.",...(menu?{reply_markup:{inline_keyboard:[[menu]]}}:{})});return true;
  }
  if(!/^https:\/\/t\.me\/(?:\+|joinchat\/)[A-Za-z0-9_-]{5,128}$/.test(link))return false;
  await (deps.call??growthTelegramCall)(deps.token,"sendMessage",{chat_id:chatId,text:"Open our free channel below.",reply_markup:{inline_keyboard:[[{text:"Open Free Channel",url:link}],...(menu?[[menu]]:[])]}});
  return true;
 }
 const key=growthStartAction(text);
 if(!key&&!known)return false;
 const row=await findAction(db,customerId,assistantId,userId,key,key?null:text);
 if(!row){if(key&&known){await (deps.call??growthTelegramCall)(deps.token,'sendMessage',{chat_id:chatId,text:'This action is no longer available.'});return true}return false;}
 if(!row.contact_id){
  if(!key)return false;
  // Existing general members can use pinned deep links; bot-first can enroll before joining.
  const membership=await (deps.call??growthTelegramCall)(deps.token,"getChatMember",{chat_id:row.general_chat_id,user_id:userId});
  const general=membership.ok?telegramMembership(membership.result):"unknown";
  if(row.acquisition_mode!=="bot_first"&&general!=="joined")return false;
  const at=Number(message.date),event=Number(updateId),timestamp=now();
  await db.prepare(`INSERT OR IGNORE INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,first_name,general_membership,reachability,last_private_inbound_at,reachability_at,reachability_event_id,general_membership_at,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,'eligible',?,?,?,?,?,?)`).bind(crypto.randomUUID(),customerId,assistantId,row.campaign_id,userId,chatId,String(message.from.first_name??"").slice(0,120),
    general,at,at,event,at,timestamp,timestamp).run();
  const contact=await db.prepare("SELECT id FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND telegram_user_id=?").bind(customerId,assistantId,row.campaign_id,userId).first<any>();
  if(!contact)return false;row.contact_id=contact.id;
 }
 return execute(db,{...row,first_name:message.from.first_name??row.first_name},chatId,userId,updateId,deps);
}

export async function handleGrowthCallback(db:D1Database,customerId:string,assistantId:string,callback:any,updateId:string,deps:Deps):Promise<boolean>{
 const key=growthCallbackAction(String(callback?.data??""));
 if(!key)return false;
 const callbackId=String(callback?.id??""),userId=String(callback?.from?.id??""),call=deps.call??growthTelegramCall;
 const answer=(body:Record<string,unknown>)=>call(deps.token,"answerCallbackQuery",{callback_query_id:callbackId,cache_time:0,...body});
 if(!callbackId||!validId(userId)||callback.from?.is_bot||callback.message?.chat?.type!=="private")return true;
 const row=await findAction(db,customerId,assistantId,userId,key,null);
 if(!row||!row.contact_id){await answer({text:"This action is no longer available."});return true}
 if(row.reachability!=="eligible"||!row.private_chat_id){
  // Telegram officially permits a bot deep link in answerCallbackQuery.url.
  // Redirecting does not grant reachability; only the resulting private inbound event does.
  await answer({url:growthStartLink(row.verified_bot_username,key)});
  return true;
 }
 if(deps.canInteract&&!await deps.canInteract(userId,String(row.private_chat_id))){await answer({text:"This action is not available right now."});return true}
 await answer({});
 await execute(db,{...row,first_name:callback.from.first_name??row.first_name},String(row.private_chat_id),userId,updateId,deps);
 return true;
}

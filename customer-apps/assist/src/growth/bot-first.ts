import { resolveAnalyticsSourceCampaign, observeAnalyticsBotStartSafely } from "./analytics-observations.ts";
import { growthTelegramCall } from "./config.ts";
import { ACTIVE_CAMPAIGN_SQL, actionMarkup, growthVipMenuMembership, growthTelegramOutcome, telegramMembership, growthWelcomeChannelMarkup } from "./acquisition.ts";
import { growthTelegramPayload } from "./telegram.ts";
import { ensureVipTemplateCommands } from "./actions.ts";
const seconds=()=>Math.floor(Date.now()/1000);
type Deps={token:string;analyticsEnabled?:boolean;call?:typeof growthTelegramCall;canInteract?:(userId:string,chatId:string)=>Promise<boolean>;now?:()=>number};
const invitePattern=/^https:\/\/t\.me\/(?:\+|joinchat\/)[A-Za-z0-9_-]{5,128}$/;
export function campaignStartKey(text:string):string|null{
 return /^\/start gc_([A-Za-z0-9_-]{1,48})$/.exec(text.trim())?.[1]??null;
}
export function campaignStartUrl(username:string,campaignId:string){
 if(!/^[A-Za-z0-9_]{5,32}$/.test(username)||!/^[A-Za-z0-9_-]{1,48}$/.test(campaignId))throw Error("invalid_campaign_start");
 return "https://t.me/"+username+"?start=gc_"+campaignId;
}
const load=(db:D1Database,customerId:string,assistantId:string,id:string)=>db.prepare(ACTIVE_CAMPAIGN_SQL+" AND g.customer_id=? AND g.assistant_id=? AND g.id=? LIMIT 1").bind(customerId,assistantId,id).first<any>();
function status(response:Awaited<ReturnType<typeof growthTelegramCall>>){
 const outcome=growthTelegramOutcome(response);
 return outcome==="sent"?"sent":outcome==="unknown"?"unknown":"failed";
}
export async function handleGrowthCampaignStart(db:D1Database,customerId:string,assistantId:string,message:any,updateId:string,deps:Deps):Promise<boolean>{
 const text=String(message?.text??"").trim(),key=campaignStartKey(text),source=/^\/start gs_([a-f0-9]{32})$/.exec(text)?.[1]??null;
 if((!key&&!source&&text!=="/start")||message?.chat?.type!=="private"||message?.business_connection_id||message?.from?.is_bot||
 !/^\d{1,20}$/.test(String(message?.from?.id??""))||!/^\d{1,20}$/.test(String(message?.chat?.id??""))||
 !Number.isSafeInteger(message.date)||!/^\d{1,16}$/.test(updateId)||!Number.isSafeInteger(Number(updateId)))return false;
 let id=key;
 if(source){id=await resolveAnalyticsSourceCampaign(db,customerId,assistantId,source);if(!id)return true}
 if(!id){
  const rows=await db.prepare(ACTIVE_CAMPAIGN_SQL+" AND g.customer_id=? AND g.assistant_id=? LIMIT 2").bind(customerId,assistantId).all<any>();
  if(rows.results?.length!==1)return false;id=String(rows.results[0].id);
 }
 const row=await load(db,customerId,assistantId,id);if(!row)return false;
 const clock=deps.now??seconds,at=clock(),call=deps.call??growthTelegramCall,userId=String(message.from.id),chatId=String(message.chat.id),event=Number(updateId);
 if(message.date>at+60)return true;
 if(deps.canInteract&&!await deps.canInteract(userId,chatId))return true;
 if(await db.prepare("SELECT id FROM growth_start_events WHERE customer_id=? AND assistant_id=? AND telegram_update_id=?").bind(customerId,assistantId,updateId).first())return true;
 const contact=await db.prepare("SELECT id,general_membership,consent_state FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND telegram_user_id=?").bind(customerId,assistantId,id,userId).first<any>();
 let general=String(contact?.general_membership??"unknown");
 if(general!=="joined"){
  const m=await call(deps.token,"getChatMember",{chat_id:row.general_chat_id,user_id:userId});
  if(m.ok)general=telegramMembership(m.result);
 }
 if(row.acquisition_mode==="channel_first"&&!contact&&general!=="joined")return Boolean(key);
 await db.prepare("INSERT INTO growth_contacts(id,customer_id,assistant_id,campaign_id,telegram_user_id,private_chat_id,first_name,general_membership,reachability,last_private_inbound_at,reachability_at,reachability_event_id,general_membership_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,'eligible',?,?,?,?,?,?) ON CONFLICT(customer_id,assistant_id,campaign_id,telegram_user_id) DO UPDATE SET private_chat_id=excluded.private_chat_id,first_name=COALESCE(NULLIF(excluded.first_name,''),growth_contacts.first_name),reachability='eligible',last_private_inbound_at=excluded.last_private_inbound_at,reachability_at=excluded.reachability_at,reachability_event_id=excluded.reachability_event_id,updated_at=excluded.updated_at WHERE growth_contacts.reachability_at<excluded.reachability_at OR (growth_contacts.reachability_at=excluded.reachability_at AND growth_contacts.reachability_event_id<excluded.reachability_event_id)")
 .bind(crypto.randomUUID(),customerId,assistantId,id,userId,chatId,String(message.from.first_name??"").slice(0,120),general,Number(message.date),Number(message.date),event,at,at,at).run();
 const current=await db.prepare("SELECT id,private_chat_id,reachability,consent_state FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND telegram_user_id=?").bind(customerId,assistantId,id,userId).first<any>();
 if(!current||current.private_chat_id!==chatId||current.reachability!=="eligible")return true;
 const claimId=crypto.randomUUID();
 const claim=await db.prepare("INSERT OR IGNORE INTO growth_start_events(id,customer_id,assistant_id,campaign_id,contact_id,telegram_update_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)").bind(claimId,customerId,assistantId,id,current.id,updateId,at,at).run();
 if(!Number(claim.meta.changes||0))return true;
 if(deps.analyticsEnabled)await observeAnalyticsBotStartSafely(db,{customerId,assistantId,campaignId:id,userId,updateId,occurredAt:Number(message.date),sourceLinkId:source});
 const fresh=await load(db,customerId,assistantId,id);
 if(!fresh){await db.prepare("UPDATE growth_start_events SET welcome_status='failed',invite_status='not_needed',updated_at=? WHERE id=?").bind(clock(),claimId).run();return true}
 const content=await db.prepare("SELECT kind,text,telegram_file_id,entities_json FROM growth_content WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND studio_archived_at IS NULL AND (kind='text' OR source_bot_id=?)").bind(customerId,assistantId,id,fresh.welcome_content_id,fresh.verified_bot_id).first<any>();
 // Resolve the active campaign's current buttons independently of its media.
 // A missing or invalid welcome asset must not leave a deleted campaign's keyboard.
 let markup:any;
 try{markup=growthWelcomeChannelMarkup({...fresh,campaign_id:id},await actionMarkup(db,{...fresh,campaign_id:id},false,await growthVipMenuMembership(db,{...fresh,campaign_id:id},userId,deps.token,call)))}catch{}
 let payload;
 const fallback=()=>growthTelegramPayload(chatId,{kind:"text",text:String(fresh.fallback_text||"Welcome! How can we help you?").slice(0,4096)},markup??{remove_keyboard:true},message.from.first_name??null);
 try{
  if(!content)throw Error("missing_content");
  payload=growthTelegramPayload(chatId,{kind:content.kind,text:content.text??"",fileId:content.telegram_file_id??undefined,entities:JSON.parse(content.entities_json||"[]")},markup??{remove_keyboard:true},message.from.first_name??null);
 }catch{payload=fallback()}
 // A direct URL switches a reply menu to inline buttons. Telegram cannot
 // remove a persistent reply keyboard and attach inline buttons in one message.
 if(fresh.welcome_mode==="reply"&&markup?.inline_keyboard){
  await call(deps.token,"sendMessage",{chat_id:chatId,text:"The menu has been updated. Choose an option below.",reply_markup:{remove_keyboard:true}});
 }
 let response=await call(deps.token,payload.method,payload.body);
 // Only a definitive rejection can safely fall back to text; unknown sends are not repeated.
 if(payload.method!=="sendMessage"&&growthTelegramOutcome(response)==="failed"&&response.error_code===400){
  const currentCampaign=await load(db,customerId,assistantId,id);
  if(currentCampaign&&currentCampaign.welcome_action_keys_json===fresh.welcome_action_keys_json&&currentCampaign.welcome_mode===fresh.welcome_mode){
   const plain=fallback();response=await call(deps.token,plain.method,plain.body);
  }
 }
 await ensureVipTemplateCommands(fresh,chatId,deps);

 await db.prepare("UPDATE growth_start_events SET welcome_status=?,updated_at=? WHERE id=? AND welcome_status='processing'").bind(status(response),clock(),claimId).run();
 const active=await load(db,customerId,assistantId,id);
 if(active&&active.acquisition_mode==="bot_first"&&general!=="joined"&&invitePattern.test(String(active.general_invite_url??""))){
  await db.prepare("UPDATE growth_start_events SET invite_status='processing',updated_at=? WHERE id=? AND invite_status='pending'").bind(clock(),claimId).run();
  const invite=await call(deps.token,"sendMessage",{chat_id:chatId,text:"Request to join our general channel below.",reply_markup:{inline_keyboard:[[{text:"Join general channel",url:active.general_invite_url}]]}});
  await db.prepare("UPDATE growth_start_events SET invite_status=?,updated_at=? WHERE id=? AND invite_status='processing'").bind(status(invite),clock(),claimId).run();
 }else await db.prepare("UPDATE growth_start_events SET invite_status='not_needed',updated_at=? WHERE id=? AND invite_status='pending'").bind(clock(),claimId).run();
 return true;
}

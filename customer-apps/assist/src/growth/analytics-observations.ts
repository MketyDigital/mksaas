/** Called only from the authenticated Telegram intake path. No operational mutations. */
const now=()=>Math.floor(Date.now()/1000);
const validUser=(value:unknown)=>/^\d{1,20}$/.test(String(value??""))&&Number.isSafeInteger(Number(value))&&Number(value)>0;
const validChat=(value:unknown)=>/^-\d{1,20}$/.test(String(value??""))&&Number.isSafeInteger(Number(value));
function membership(member:any):"joined"|"left"|"unknown"{
 if(["creator","administrator","member"].includes(member?.status)||member?.status==="restricted"&&member.is_member===true)return "joined";
 if(["left","kicked"].includes(member?.status)||member?.status==="restricted"&&member.is_member===false)return "left";
 return "unknown";
}
export function analyticsMembershipObservation(update:any,at=now()):{chat:string;user:string;event:string;kind:"request"|"join"|"leave";occurredAt:number}|null{
 const request=update?.chat_join_request,change=update?.chat_member,item=request??change;
 const event=String(update?.update_id??"");
 if(!item||!["channel","supergroup"].includes(item.chat?.type)||!validChat(item.chat.id)||!/^\d{1,20}$/.test(event)||!Number.isSafeInteger(Number(event))||!Number.isSafeInteger(item.date)||item.date<at-7*86400||item.date>at+60)return null;
 const user=request?request.from:change.new_chat_member?.user;
 if(!validUser(user?.id)||user?.is_bot)return null;
 let kind:"request"|"join"|"leave"="request";
 if(!request){
  if(String(change.old_chat_member?.user?.id??"")!==String(user.id))return null;
  const old=membership(change.old_chat_member),next=membership(change.new_chat_member);
  if(old==="unknown"||next==="unknown"||old===next)return null;
  kind=next==="joined"?"join":"leave";
 }
 return {chat:String(item.chat.id),user:String(user.id),event,kind,occurredAt:item.date};
}
/** One gated insert; no pre-read or contact creation. Prefer a uniquely matched
 * active campaign; otherwise a uniquely matched paused campaign. */
export async function observeAnalyticsMembership(db:D1Database,customerId:string,assistantId:string,update:any):Promise<boolean>{
 const e=analyticsMembershipObservation(update);if(!e)return false;
 const result=await db.prepare(`WITH matches AS (
  SELECT g.id,g.customer_id,g.assistant_id,g.status,s.verified_bot_id,
  CASE WHEN g.general_chat_id=? THEN 'general_' ELSE 'vip_' END AS prefix
  FROM growth_campaigns g
  JOIN customers c ON c.id=g.customer_id AND c.status='active'
  JOIN feature_policy fp ON fp.customer_id=g.customer_id AND fp.growth_analytics_enabled=1 AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1 AND fp.growth_analytics_paused=0
  JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
  JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id AND s.verified_at IS NOT NULL
  JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
  WHERE g.customer_id=? AND g.assistant_id=? AND g.status IN ('active','paused') AND (g.general_chat_id=? OR g.vip_chat_id=?)
 ), chosen AS (
  SELECT * FROM matches WHERE status='active' OR NOT EXISTS(SELECT 1 FROM matches WHERE status='active')
 )
 INSERT OR IGNORE INTO growth_analytics_observations(customer_id,assistant_id,campaign_id,bot_id,telegram_update_id,telegram_user_id,kind,occurred_at)
 SELECT customer_id,assistant_id,id,verified_bot_id,?,?,prefix||?,? FROM chosen WHERE (SELECT COUNT(*) FROM chosen)=1`)
 .bind(e.chat,customerId,assistantId,e.chat,e.chat,e.event,e.user,e.kind,e.occurredAt).run();
 return Number(result.meta.changes||0)>0;
}
let lastDiagnostic=0;
/** Analytics failure must not fail or retry a business webhook. Bounded diagnostics. */
export async function observeAnalyticsMembershipSafely(db:D1Database,customerId:string,assistantId:string,update:any):Promise<void>{
 try{await observeAnalyticsMembership(db,customerId,assistantId,update)}catch{
  const at=now();if(at-lastDiagnostic>=300){lastDiagnostic=at;console.error("growth_analytics_observation_failed")}
 }
}

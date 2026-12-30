/** Called only from the authenticated Telegram intake path. No operational mutations. */
const now=()=>Math.floor(Date.now()/1000);
const validUser=(value:unknown)=>/^\d{1,20}$/.test(String(value??""))&&Number.isSafeInteger(Number(value))&&Number(value)>0;
const validChat=(value:unknown)=>/^-\d{1,20}$/.test(String(value??""))&&Number.isSafeInteger(Number(value));
function membership(member:any):"joined"|"left"|"unknown"{
 if(["creator","administrator","member"].includes(member?.status)||member?.status==="restricted"&&member.is_member===true)return "joined";
 if(["left","kicked"].includes(member?.status)||member?.status==="restricted"&&member.is_member===false)return "left";
 return "unknown";
}
export function analyticsMembershipObservation(update:any,at=now()):{chat:string;user:string;event:string;kind:"request"|"join"|"leave";occurredAt:number;inviteUrl:string|null;inviteBotId:string|null}|null{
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
 const link=item.invite_link;
 const verified=link?.creates_join_request===true&&link?.is_revoked!==true&&/^https:\/\/t\.me\/(?:\+|joinchat\/)[A-Za-z0-9_-]{5,128}$/.test(String(link.invite_link??""))&&validUser(link.creator?.id);
 return {chat:String(item.chat.id),user:String(user.id),event,kind,occurredAt:item.date,inviteUrl:verified?String(link.invite_link):null,inviteBotId:verified?String(link.creator.id):null};
}
/** One gated insert; no pre-read or contact creation. Prefer a uniquely matched
 * active campaign; otherwise a uniquely matched paused campaign. */
export async function observeAnalyticsMembership(db:D1Database,customerId:string,assistantId:string,update:any):Promise<boolean>{
 const e=analyticsMembershipObservation(update);if(!e)return false;
 const source=e.inviteUrl&&e.inviteBotId?`(SELECT l.id FROM growth_analytics_links l JOIN feature_policy f ON f.customer_id=l.customer_id AND f.growth_analytics_source_limit>0 WHERE l.customer_id=chosen.customer_id AND l.assistant_id=chosen.assistant_id AND l.campaign_id=chosen.id AND l.is_default=0 AND l.capture_enabled=1 AND l.source_invite_url=? AND l.source_invite_bot_id=? AND l.source_invite_bot_id=chosen.verified_bot_id AND l.source_invite_chat_id=? AND chosen.prefix='general_')`:"NULL";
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
 INSERT OR IGNORE INTO growth_analytics_observations(customer_id,assistant_id,campaign_id,bot_id,telegram_update_id,telegram_user_id,kind,occurred_at,source_link_id)
 SELECT customer_id,assistant_id,id,verified_bot_id,?,?,prefix||?,?,${source} FROM chosen WHERE (SELECT COUNT(*) FROM chosen)=1`)
 .bind(e.chat,customerId,assistantId,e.chat,e.chat,e.event,e.user,e.kind,e.occurredAt,...(source==="NULL"?[]:[e.inviteUrl,e.inviteBotId,e.chat])).run();
 return Number(result.meta.changes||0)>0;
}
let lastDiagnostic=0;
/** Analytics failure must not fail or retry a business webhook. Bounded diagnostics. */
export async function observeAnalyticsMembershipSafely(db:D1Database,customerId:string,assistantId:string,update:any):Promise<void>{
 try{await observeAnalyticsMembership(db,customerId,assistantId,update)}catch{
  const at=now();if(at-lastDiagnostic>=300){lastDiagnostic=at;console.error("growth_analytics_observation_failed")}
 }
}

/** Named start tokens are operational aliases, even with analytics paused/revoked.
 * Only the verified same assistant/campaign can resolve the alias. */
export async function resolveAnalyticsSourceCampaign(db:D1Database,customerId:string,assistantId:string,linkId:string):Promise<string|null>{
 if(!/^[a-f0-9]{32}$/.test(linkId))return null;
 const row=await db.prepare(`SELECT g.id FROM growth_analytics_links l JOIN growth_campaigns g ON g.id=l.campaign_id AND g.customer_id=l.customer_id AND g.assistant_id=l.assistant_id
  WHERE l.id=? AND l.customer_id=? AND l.assistant_id=? AND l.is_default=0 AND g.acquisition_mode='bot_first'`).bind(linkId,customerId,assistantId).first<any>();
 return row?String(row.id):null;
}
export async function observeAnalyticsBotStartSafely(db:D1Database,input:{customerId:string;assistantId:string;campaignId:string;userId:string;updateId:string;occurredAt:number;sourceLinkId:string|null}):Promise<void>{
 const e=input;
 if(!validUser(e.userId)||!/^\d{1,16}$/.test(e.updateId)||!Number.isSafeInteger(e.occurredAt)||e.occurredAt<now()-7*86400||e.occurredAt>now()+60)return;
 try{
  await db.prepare(`INSERT OR IGNORE INTO growth_analytics_observations(customer_id,assistant_id,campaign_id,bot_id,telegram_update_id,telegram_user_id,kind,occurred_at,source_link_id)
   SELECT g.customer_id,g.assistant_id,g.id,s.verified_bot_id,?,?,'bot_start',?,
   CASE WHEN f.growth_analytics_source_limit>0 THEN (SELECT l.id FROM growth_analytics_links l WHERE l.id=? AND l.customer_id=g.customer_id AND l.assistant_id=g.assistant_id AND l.campaign_id=g.id AND l.is_default=0 AND l.capture_enabled=1) ELSE NULL END
   FROM growth_campaigns g JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id AND s.verified_at IS NOT NULL
   JOIN feature_policy f ON f.customer_id=g.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1 AND f.growth_analytics_paused=0
   JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
   JOIN customers c ON c.id=g.customer_id AND c.status='active'
   JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
   WHERE g.customer_id=? AND g.assistant_id=? AND g.id=? AND g.status='active'`).bind(e.updateId,e.userId,e.occurredAt,e.sourceLinkId,e.customerId,e.assistantId,e.campaignId).run();
 }catch{const at=now();if(at-lastDiagnostic>=300){lastDiagnostic=at;console.error("growth_analytics_observation_failed")}}
}

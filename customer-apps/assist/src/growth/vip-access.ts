import {observeGrowthLifecycleSafely} from "./analytics-lifecycle.ts";
import { vipMessage } from "./vip-messages.ts";
import { growthTelegramCall } from "./config.ts";
import { growthTelegramOutcome, telegramMembership } from "./acquisition.ts";
import { reserveGrowthSend, growthRetrySeconds } from "./delivery.ts";
const seconds=()=>Math.floor(Date.now()/1000);
const LEASE=90,MAX_ATTEMPTS=5;
const validUser=(v:unknown)=>/^\d{1,20}$/.test(String(v??""));
const invitePattern=/^https:\/\/t\.me\/(?:\+|joinchat\/)[A-Za-z0-9_-]{5,128}$/;
type Deps={analyticsEnabled?:boolean;getToken:(id:string)=>Promise<string|null>;canDeliver?:(customerId:string,assistantId:string,userId:string,chatId:string)=>Promise<boolean>;call?:typeof growthTelegramCall;now?:()=>number;perBotLimit?:number};
const ACTIVE=`JOIN growth_campaigns g ON g.id=WORK.campaign_id AND g.customer_id=WORK.customer_id AND g.assistant_id=WORK.assistant_id AND g.status='active'
 JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.verified_at IS NOT NULL
 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
 JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
 JOIN feature_policy fp ON fp.customer_id=g.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
 JOIN customers c ON c.id=g.customer_id AND c.status='active' AND c.automation_paused=0
 JOIN assistants a ON a.id=g.assistant_id AND a.customer_id=g.customer_id AND a.status='active' AND a.automation_paused=0`;
const active=(alias:string)=>ACTIVE.replaceAll("WORK",alias);
const GRANTED=`EXISTS(SELECT 1 FROM growth_vip_entitlements v
 JOIN human_approval_requests h ON h.id=v.approval_id AND h.customer_id=v.customer_id AND h.assistant_id=v.assistant_id AND h.status='approved'
 JOIN growth_vip_applications approved_app ON approved_app.id=v.application_id AND approved_app.customer_id=v.customer_id AND approved_app.assistant_id=v.assistant_id AND approved_app.campaign_id=v.campaign_id AND approved_app.contact_id=v.contact_id AND approved_app.status='approved'
 WHERE v.customer_id=WORK.customer_id AND v.assistant_id=WORK.assistant_id AND v.campaign_id=WORK.campaign_id AND v.contact_id=WORK.contact_id AND v.status='granted')`;
const granted=(alias:string)=>GRANTED.replaceAll("WORK",alias);

export async function ingestGrowthVipJoin(db:D1Database,customerId:string,assistantId:string,update:any,deps:Deps):Promise<boolean>{
 const r=update.chat_join_request,event=String(update.update_id??"");
 if(r?.chat?.type!=="channel"||r?.from?.is_bot||!validUser(r?.from?.id)||!Number.isSafeInteger(Number(event))||!Number.isSafeInteger(r.date)||!r.chat?.id)return false;
 const at=(deps.now??seconds)();
 if(r.date>at+60)return false;
 const campaigns=await db.prepare(`SELECT g.id FROM growth_campaigns g
 JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.verified_at IS NOT NULL
 JOIN assistant_channels ch ON ch.customer_id=g.customer_id AND ch.assistant_id=g.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
 JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
 JOIN feature_policy fp ON fp.customer_id=g.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
 WHERE g.customer_id=? AND g.assistant_id=? AND g.vip_chat_id=? AND g.status='active' LIMIT 2`).bind(customerId,assistantId,String(r.chat.id)).all<any>();
 if(!campaigns.results?.length)return false;
 if(campaigns.results.length!==1)return true;
 const campaignId=String(campaigns.results[0].id),userId=String(r.from.id);
 const contact=await db.prepare("SELECT id,vip_membership FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND telegram_user_id=?").bind(customerId,assistantId,campaignId,userId).first<any>();
 if(!contact)return true; // Shared invite link does not create a contact or permit access.
 const allowed=await db.prepare(`SELECT 1 FROM growth_contacts ct WHERE ct.customer_id=? AND ct.assistant_id=? AND ct.campaign_id=? AND ct.id=?
 AND EXISTS(SELECT 1 FROM growth_vip_entitlements v JOIN human_approval_requests h ON h.id=v.approval_id AND h.customer_id=v.customer_id AND h.assistant_id=v.assistant_id AND h.status='approved'
 JOIN growth_vip_applications app ON app.id=v.application_id AND app.status='approved' AND app.customer_id=v.customer_id AND app.assistant_id=v.assistant_id AND app.campaign_id=v.campaign_id AND app.contact_id=v.contact_id
 WHERE v.customer_id=ct.customer_id AND v.assistant_id=ct.assistant_id AND v.campaign_id=ct.campaign_id AND v.contact_id=ct.id AND v.status='granted')`).bind(customerId,assistantId,campaignId,contact.id).first();
 await db.batch([
  db.prepare(`INSERT OR IGNORE INTO growth_vip_join_requests(id,customer_id,assistant_id,campaign_id,contact_id,telegram_update_id,chat_id,requested_at,retry_at,created_at,updated_at)
   VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(crypto.randomUUID(),customerId,assistantId,campaignId,contact.id,event,String(r.chat.id),r.date,allowed?at:null,at,at),
  db.prepare(`UPDATE growth_contacts SET vip_membership='requested',vip_membership_at=?,vip_event_id=?,updated_at=?
   WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND vip_membership<>'joined' AND (vip_membership_at<? OR (vip_membership_at=? AND vip_event_id<?))`)
   .bind(r.date,Number(event),at,customerId,assistantId,campaignId,contact.id,r.date,r.date,Number(event))
 ]);
 // Close the grant-vs-request race: an entitlement granted between lookup and insert must become due.
 await db.prepare(`UPDATE growth_vip_join_requests AS j SET retry_at=COALESCE(retry_at,?),updated_at=? WHERE customer_id=? AND assistant_id=? AND telegram_update_id=? AND status='pending' AND ${granted("j")}`).bind(at,at,customerId,assistantId,event).run();
 const row=await db.prepare("SELECT id,retry_at FROM growth_vip_join_requests WHERE customer_id=? AND assistant_id=? AND telegram_update_id=?").bind(customerId,assistantId,event).first<any>();
 if(row&&row.retry_at!=null)await processVipJoin(db,row.id,deps);
 return true;
}
async function loadJoin(db:D1Database,id:string){
 return db.prepare(`SELECT j.*,ct.telegram_user_id,ct.vip_membership,g.vip_chat_id,s.verified_bot_id FROM growth_vip_join_requests j ${active("j")}
 JOIN growth_contacts ct ON ct.id=j.contact_id AND ct.customer_id=j.customer_id AND ct.assistant_id=j.assistant_id AND ct.campaign_id=j.campaign_id
 WHERE j.id=? AND j.chat_id=g.vip_chat_id AND ${granted("j")} LIMIT 1`).bind(id).first<any>();
}
async function finishJoin(db:D1Database,row:any,at:number,status:string,error:string|null,retryAt:number|null){
 const change=db.prepare("UPDATE growth_vip_join_requests SET status=?,last_error=?,retry_at=?,claimed_at=NULL,updated_at=? WHERE id=? AND customer_id=? AND assistant_id=? AND status='processing' AND claimed_at=?")
  .bind(status,error,retryAt,at,row.id,row.customer_id,row.assistant_id,row.claimed_at);
 if(status==="approved")await db.batch([change,db.prepare(`UPDATE growth_contacts SET vip_membership='joined',vip_membership_at=?,updated_at=?
 WHERE id=? AND customer_id=? AND assistant_id=? AND campaign_id=? AND (vip_membership_at<? OR (vip_membership_at=? AND vip_membership='requested' AND vip_event_id<=?))
 AND EXISTS(SELECT 1 FROM growth_vip_join_requests j WHERE j.id=? AND j.status='approved')`).bind(at,at,row.contact_id,row.customer_id,row.assistant_id,row.campaign_id,at,at,Number(row.telegram_update_id),row.id)]);
 else await change.run();
}
async function processVipJoin(db:D1Database,id:string,deps:Deps){
 const clock=deps.now??seconds,at=clock(),call=deps.call??growthTelegramCall;
 let row=await loadJoin(db,id);
 if(!row||row.retry_at==null||row.retry_at>at||["approved","denied","failed"].includes(row.status))return;
 const claim=await db.prepare(`UPDATE growth_vip_join_requests SET status='processing',attempts=attempts+1,claimed_at=?,retry_at=?,updated_at=?
 WHERE id=? AND retry_at<=? AND attempts<? AND (status IN ('pending','unknown') OR (status='processing' AND claimed_at<=?)) RETURNING claimed_at,attempts`)
 .bind(at,at+LEASE,at,id,at,MAX_ATTEMPTS,at-LEASE).first<any>();
 if(!claim)return;row={...row,...claim};
 const token=await deps.getToken(row.assistant_id);
 if(!token){await finishJoin(db,row,clock(),"unknown","token_unavailable",null);return}
 const validClaim=async()=>{const fresh=await loadJoin(db,id);return fresh&&fresh.verified_bot_id===row.verified_bot_id&&fresh.status==='processing'&&fresh.claimed_at===claim.claimed_at};
 if(!await validClaim()){await finishJoin(db,row,clock(),"unknown","entitlement_or_transport_changed",null);return}
 if(Number(row.attempts)>1||row.vip_membership==="joined"){
  const current=await call(token,"getChatMember",{chat_id:row.chat_id,user_id:row.telegram_user_id});
  if(current.ok&&telegramMembership(current.result)==="joined"){await finishJoin(db,row,clock(),"approved",null,null);return}
 }
 if(!await validClaim()){await finishJoin(db,row,clock(),"denied","entitlement_or_transport_changed",null);return}
 const response=await call(token,"approveChatJoinRequest",{chat_id:row.chat_id,user_id:row.telegram_user_id});
 if(response.ok&&response.result===true){await finishJoin(db,row,clock(),"approved",null,null);return}
 const current=await call(token,"getChatMember",{chat_id:row.chat_id,user_id:row.telegram_user_id});
 if(current.ok&&telegramMembership(current.result)==="joined"){await finishJoin(db,row,clock(),"approved",null,null);return}
 const outcome=growthTelegramOutcome(response),retry=(outcome==="retry"||outcome==="unknown")&&Number(row.attempts)<MAX_ATTEMPTS;
 await finishJoin(db,row,clock(),outcome==="unknown"||retry?"unknown":"failed",retry?"vip_approval_retry":"vip_approval_failed",retry?clock()+growthRetrySeconds(response):null);
}
async function loadInvite(db:D1Database,id:string,analytics=false){
 return db.prepare(`SELECT app.*,${analytics?'fp.growth_analytics_enabled AS analytics_enabled,fp.growth_analytics_paused AS analytics_paused,':''}ct.telegram_user_id,ct.private_chat_id,ct.reachability,ct.vip_membership,g.vip_invite_url,g.vip_chat_id,s.verified_bot_id,s.vip_link_bot_id,s.vip_link_verified_at,ct.first_name,m.instructions,m.require_photo,m.require_reference,m.customer_messages_json
 FROM growth_vip_applications app ${active("app")}
 JOIN growth_vip_methods m ON m.id=app.method_id AND m.customer_id=app.customer_id AND m.assistant_id=app.assistant_id AND m.campaign_id=app.campaign_id
 JOIN growth_contacts ct ON ct.id=app.contact_id AND ct.customer_id=app.customer_id AND ct.assistant_id=app.assistant_id AND ct.campaign_id=app.campaign_id
 WHERE app.id=? AND app.status='approved' AND ${granted("app")} LIMIT 1`).bind(id).first<any>();
}
async function finishInvite(db:D1Database,row:any,at:number,status:string,retryAt:number|null){
 const result=await db.prepare("UPDATE growth_vip_applications SET invite_status=?,invite_retry_at=?,invite_claimed_at=NULL,updated_at=? WHERE id=? AND customer_id=? AND assistant_id=? AND invite_status='processing' AND invite_claimed_at=?")
  .bind(status,retryAt,at,row.id,row.customer_id,row.assistant_id,row.invite_claimed_at).run();
 if(Number(result.meta.changes||0)&&Number(row.analytics_enabled)===1&&Number(row.analytics_paused)===0){const kind=status==='sent'?'vip_invite_sent':status==='failed'?'vip_invite_failed':status==='unknown'?'vip_invite_unknown':null;if(kind)await observeGrowthLifecycleSafely(db,row,kind,row.id,at);}
}
async function sendInvite(db:D1Database,id:string,deps:Deps){
 const clock=deps.now??seconds,at=clock(),call=deps.call??growthTelegramCall;
 let row=await loadInvite(db,id,deps.analyticsEnabled===true);if(!row||row.invite_status!=="pending"||row.invite_retry_at==null||row.invite_retry_at>at)return;
 const claim=await db.prepare("UPDATE growth_vip_applications SET invite_status='processing',invite_claimed_at=?,invite_retry_at=? WHERE id=? AND status='approved' AND invite_status='pending' AND invite_retry_at<=? RETURNING invite_claimed_at").bind(at,at+LEASE,id,at).first<any>();
 if(!claim)return;row={...row,...claim};
 if(row.vip_membership==="joined"){await finishInvite(db,row,clock(),"not_needed",null);return}
 if(row.reachability!=="eligible"||!row.private_chat_id||!invitePattern.test(String(row.vip_invite_url??""))||row.vip_link_bot_id!==row.verified_bot_id||row.vip_link_verified_at==null){await finishInvite(db,row,clock(),"failed",null);return}
 if(deps.canDeliver&&!await deps.canDeliver(row.customer_id,row.assistant_id,row.telegram_user_id,row.private_chat_id)){await finishInvite(db,row,clock(),"failed",null);return}
 const token=await deps.getToken(row.assistant_id);if(!token){await finishInvite(db,row,clock(),"failed",null);return}
 if(!await reserveGrowthSend(db,row.verified_bot_id,clock(),deps.perBotLimit)){await finishInvite(db,row,clock(),"pending",clock()+60);return}
 const fresh=await loadInvite(db,id,deps.analyticsEnabled===true);
 if(!fresh||fresh.invite_status!=="processing"||fresh.invite_claimed_at!==claim.invite_claimed_at||fresh.verified_bot_id!==row.verified_bot_id||fresh.private_chat_id!==row.private_chat_id||fresh.reachability!=="eligible"||fresh.vip_link_bot_id!==fresh.verified_bot_id||fresh.vip_link_verified_at==null){await finishInvite(db,row,clock(),"failed",null);return}
 if(fresh.vip_membership==="joined"){await finishInvite(db,row,clock(),"not_needed",null);return}
 const attempt=await db.prepare("UPDATE growth_vip_applications SET invite_attempts=invite_attempts+1 WHERE id=? AND invite_status='processing' AND invite_claimed_at=? AND invite_attempts<4 RETURNING invite_attempts").bind(id,row.invite_claimed_at).first<any>();
 if(!attempt){await finishInvite(db,row,clock(),"failed",null);return}
 const final=await loadInvite(db,id,deps.analyticsEnabled===true);
 if(!final||final.invite_status!=="processing"||final.invite_claimed_at!==claim.invite_claimed_at||final.verified_bot_id!==row.verified_bot_id||final.private_chat_id!==row.private_chat_id||final.vip_invite_url!==fresh.vip_invite_url||final.vip_link_bot_id!==final.verified_bot_id||final.vip_link_verified_at==null||final.reachability!=="eligible"){await finishInvite(db,row,clock(),"failed",null);return}
 if(final.vip_membership==="joined"){await finishInvite(db,row,clock(),"not_needed",null);return}
 const response=await call(token,"sendMessage",{chat_id:final.private_chat_id,text:vipMessage(final,"invitation"),reply_markup:{inline_keyboard:[[{text:vipMessage(final,"inviteButton"),url:fresh.vip_invite_url}]]}});
 const outcome=growthTelegramOutcome(response);
 if(outcome==="retry"){
  const next=clock()+growthRetrySeconds(response);
  await db.prepare("UPDATE growth_bot_send_budget SET blocked_until=MAX(blocked_until,?) WHERE bot_id=?").bind(next,row.verified_bot_id).run();
  await finishInvite(db,row,clock(),Number(attempt.invite_attempts)<4?"pending":"failed",Number(attempt.invite_attempts)<4?next:null);
 }else await finishInvite(db,row,clock(),outcome==="sent"?"sent":outcome==="unknown"?"unknown":"failed",null);
}
export async function processGrowthVipAccess(db:D1Database,deps:Deps){
 const at=(deps.now??seconds)();
 const joins=await db.prepare(`SELECT j.id FROM growth_vip_join_requests j ${active("j")} WHERE j.retry_at IS NOT NULL AND j.retry_at<=? AND j.status IN ('pending','processing','unknown') AND j.attempts<? AND ${granted("j")} ORDER BY j.retry_at,j.id LIMIT 5`).bind(at,MAX_ATTEMPTS).all<any>();
 for(const row of joins.results??[])await processVipJoin(db,row.id,deps).catch(()=>undefined);
 await db.prepare("UPDATE growth_vip_applications SET invite_status='unknown',invite_claimed_at=NULL,invite_retry_at=NULL,updated_at=? WHERE id IN (SELECT id FROM growth_vip_applications WHERE status='approved' AND invite_status='processing' AND invite_retry_at<=? AND invite_claimed_at<=? ORDER BY invite_retry_at,id LIMIT 10)").bind(at,at,at-LEASE).run();
 const invitations=await db.prepare(`SELECT app.id FROM growth_vip_applications app ${active("app")} WHERE app.status='approved' AND app.invite_status='pending' AND app.invite_retry_at IS NOT NULL AND app.invite_retry_at<=? AND ${granted("app")} ORDER BY app.invite_retry_at,app.id LIMIT 5`).bind(at).all<any>();
 for(const row of invitations.results??[])await sendInvite(db,row.id,deps).catch(()=>undefined);
}

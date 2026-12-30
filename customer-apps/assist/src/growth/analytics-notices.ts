/** Low-frequency, durable analytics owner notices. Telegram delivery is best effort:
 * a crash/ambiguous send is never replayed (portal notice remains visible).
 * Reuse linked, active owner identities and existing credit-alert preference. */
type Recipient={assistantId:string;telegramUserId:string};
type Notice={id:string;customer_id:string;period:string;kind:string;used:number;total:number;created_at:number};
const now=()=>Math.floor(Date.now()/1000);
export function analyticsNoticeText(n:Notice){
 const usage=Number(n.used).toLocaleString("en-US")+"/"+Number(n.total).toLocaleString("en-US")+" events";
 const label=n.kind==="operator_pause"?"Operator paused analytics collection":n.kind==="operator_resume"?"Operator resumed analytics policy":n.kind==="threshold_100"?"Monthly analytics allowance reached":n.kind==="threshold_95"?"Analytics allowance reached 95%":"Analytics allowance reached 80%";
 return "Mkety Assist: "+label+" ("+n.period+" UTC; "+usage+" at the time). Review Growth Analytics in your portal for the current allowance and status. Existing Telegram links, bot onboarding and automation are unaffected by analytics limits.";
}
export async function listAnalyticsNotices(db:D1Database,customerId:string){
 const result=await db.prepare("SELECT kind,period,used,total,status,created_at,recipient_count,sent_count FROM growth_analytics_notices WHERE customer_id=? AND period=strftime('%Y-%m','now') ORDER BY created_at DESC,id DESC LIMIT 12").bind(customerId).all<any>();
 return result.results??[];
}
export async function processAnalyticsNotices(db:D1Database,deliver:(recipient:Recipient,message:string)=>Promise<boolean>,at=now(),limit=20){
 const result=await db.prepare("SELECT id,customer_id,period,kind,used,total,created_at FROM growth_analytics_notices WHERE status='pending' ORDER BY created_at,id LIMIT ?").bind(Math.max(1,Math.min(30,Math.trunc(limit)))).all<Notice>();
 let processed=0;
 for(const notice of result.results??[]){
  const claim=await db.prepare("UPDATE growth_analytics_notices SET status='sending',claimed_at=? WHERE id=? AND status='pending'").bind(at,notice.id).run();
  if(!Number(claim.meta.changes||0))continue;
  const period=new Date(at*1000).toISOString().slice(0,7);
  if(notice.period!==period){
   await db.prepare("UPDATE growth_analytics_notices SET status='skipped',completed_at=? WHERE id=? AND status='sending'").bind(at,notice.id).run();continue;
  }
  const rows=await db.prepare(`SELECT DISTINCT u.id,u.telegram_user_id,u.telegram_recovery_assistant_id AS assistant_id
   FROM customer_users cu JOIN users u ON u.id=cu.user_id AND u.status='active'
   JOIN customers c ON c.id=cu.customer_id AND c.status='active'
   JOIN feature_policy f ON f.customer_id=cu.customer_id AND f.growth_analytics_enabled=1
   JOIN assistants a ON a.id=u.telegram_recovery_assistant_id AND a.customer_id=cu.customer_id AND a.status='active'
   JOIN assistant_channels ch ON ch.customer_id=cu.customer_id AND ch.assistant_id=a.id AND ch.channel='telegram' AND ch.status='active'
   LEFT JOIN owner_credit_alert_preferences p ON p.customer_id=cu.customer_id AND p.user_id=u.id
   WHERE cu.customer_id=? AND cu.role='owner' AND u.telegram_user_id IS NOT NULL AND COALESCE(p.enabled,1)=1
   ORDER BY u.id LIMIT 50`).bind(notice.customer_id).all<any>();
  let sent=0,unknown=0;
  const recipients=rows.results??[];
  for(const r of recipients){
   try{if(await deliver({assistantId:String(r.assistant_id),telegramUserId:String(r.telegram_user_id)},analyticsNoticeText(notice)))sent++}catch{unknown++}
  }
  const status=recipients.length===0?"skipped":sent===recipients.length?"sent":sent>0?"partial":unknown>0?"unknown":"failed";
  await db.prepare("UPDATE growth_analytics_notices SET status=?,recipient_count=?,sent_count=?,completed_at=? WHERE id=? AND status='sending'").bind(status,recipients.length,sent,at,notice.id).run();
  processed++;
 }
 // Claims may have sent some messages before a crash. Never retry ambiguous Telegram sends.
 await db.prepare("UPDATE growth_analytics_notices SET status='unknown',completed_at=? WHERE id IN (SELECT id FROM growth_analytics_notices WHERE status='sending' AND claimed_at<? ORDER BY claimed_at LIMIT 30)").bind(at,at-900).run();
 return {processed};
}

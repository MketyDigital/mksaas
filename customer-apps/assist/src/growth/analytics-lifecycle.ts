/** Best-effort facts copied only after an authoritative operational transition committed.
 * Never install analytics triggers on operational admission, approval or delivery tables.
 * Caller passes a confirmed domain record ID, not an untrusted user-supplied event. */
type Scope={customer_id:string;assistant_id:string;campaign_id:string;contact_id:string};
type Kind="action_received"|"vip_application"|"vip_evidence"|"vip_review"|"vip_approved"|"vip_rejected"|"vip_cancelled"|"vip_invite_sent"|"vip_invite_failed"|"vip_invite_unknown"|"delivery_sent"|"delivery_failed"|"delivery_unknown"|"delivery_suppressed";
const now=()=>Math.floor(Date.now()/1000);
const allowed=new Set<Kind>(["action_received","vip_application","vip_evidence","vip_review","vip_approved","vip_rejected","vip_cancelled","vip_invite_sent","vip_invite_failed","vip_invite_unknown","delivery_sent","delivery_failed","delivery_unknown","delivery_suppressed"]);
let lastError=0;
function diagnostic(){const at=now();if(at-lastError>=300){lastError=at;console.error("growth_analytics_lifecycle_failed")}}
export async function observeGrowthLifecycle(db:D1Database,scope:Scope,kind:Kind,ref:string,at:number,detail?:string):Promise<boolean>{
 if(!allowed.has(kind)||typeof ref!=="string"||ref.length<1||ref.length>160||!Number.isSafeInteger(at)||at<now()-7*86400||at>now()+60)return false;
 const result=await db.prepare(`INSERT OR IGNORE INTO growth_analytics_observations(customer_id,assistant_id,campaign_id,bot_id,telegram_update_id,telegram_user_id,kind,occurred_at,detail_key)
 SELECT ct.customer_id,ct.assistant_id,ct.campaign_id,'domain',?,ct.telegram_user_id,?,?,?
 FROM growth_contacts ct
 JOIN growth_campaigns g ON g.customer_id=ct.customer_id AND g.assistant_id=ct.assistant_id AND g.id=ct.campaign_id AND g.status IN ('active','paused')
 JOIN feature_policy f ON f.customer_id=ct.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1 AND f.growth_analytics_paused=0
 JOIN growth_assistant_policies p ON p.customer_id=ct.customer_id AND p.assistant_id=ct.assistant_id AND p.enabled=1
 JOIN customers c ON c.id=ct.customer_id AND c.status='active'
 WHERE ct.customer_id=? AND ct.assistant_id=? AND ct.campaign_id=? AND ct.id=?`).bind(ref,kind,at,typeof detail==="string"&&detail.length<=160?detail:null,scope.customer_id,scope.assistant_id,scope.campaign_id,scope.contact_id).run();
 return Number(result.meta.changes||0)>0;
}
export async function observeGrowthLifecycleSafely(db:D1Database,scope:Scope,kind:Kind,ref:string,at:number,detail?:string):Promise<void>{
 try{await observeGrowthLifecycle(db,scope,kind,ref,at,detail)}catch{diagnostic()}
}
/** Human approval decisions are authoritative only after the Growth application transition.
 * One scoped indexed insert; no evidence text or human decision text is retained. */
export async function observeGrowthDecisionSafely(db:D1Database,customerId:string,assistantId:string,approvalId:string,at:number):Promise<void>{
 try{
  await db.prepare(`INSERT OR IGNORE INTO growth_analytics_observations(customer_id,assistant_id,campaign_id,bot_id,telegram_update_id,telegram_user_id,kind,occurred_at)
  SELECT app.customer_id,app.assistant_id,app.campaign_id,'domain',app.id,ct.telegram_user_id,
  iif(app.status='approved','vip_approved',iif(app.status='rejected','vip_rejected','vip_cancelled')),?
  FROM growth_vip_applications app JOIN human_approval_requests h ON h.id=app.approval_id AND h.customer_id=app.customer_id AND h.assistant_id=app.assistant_id AND h.requested_by='growth:'||app.id
  JOIN growth_contacts ct ON ct.customer_id=app.customer_id AND ct.assistant_id=app.assistant_id AND ct.campaign_id=app.campaign_id AND ct.id=app.contact_id
  JOIN growth_campaigns g ON g.customer_id=app.customer_id AND g.assistant_id=app.assistant_id AND g.id=app.campaign_id AND g.status IN ('active','paused')
  JOIN feature_policy f ON f.customer_id=app.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1 AND f.growth_analytics_paused=0
  JOIN growth_assistant_policies p ON p.customer_id=app.customer_id AND p.assistant_id=app.assistant_id AND p.enabled=1
  JOIN customers c ON c.id=app.customer_id AND c.status='active'
  WHERE app.customer_id=? AND app.assistant_id=? AND app.approval_id=? AND app.updated_at=? AND app.status IN ('approved','rejected','cancelled')
   AND h.status IN ('approved','rejected','answered','cancelled') AND h.decided_at=?`).bind(at,customerId,assistantId,approvalId,at,at).run();
 }catch{diagnostic()}
}

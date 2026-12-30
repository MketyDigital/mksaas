/** Authenticated workspace owner checkout offers. No bearer-only payment authority. */
type Session={customerId:string;userId:string;role:string};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const uid=()=>crypto.randomUUID().replaceAll("-","");
const methods=["any","mkredit","nowpayments","flutterwave","kora"];
const validId=(s:unknown):s is string=>typeof s==="string"&&/^[a-f0-9]{32}$/.test(s);
const int=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const ready="f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1 AND c.status='active'";
export async function handleAnalyticsPaymentLinksOps(request:Request,db:D1Database,operatorId:string):Promise<Response|null>{
 const u=new URL(request.url);if(u.pathname!=="/api/ops/growth-analytics-payment-links")return null;
 if(request.method==="GET"){
  const customerId=u.searchParams.get("customerId")||"";
  if(!customerId||customerId.length>160)return json({error:"invalid_customer"},400);
  const domain=await db.prepare("SELECT hostname FROM customer_domains WHERE customer_id=? AND is_primary=1 AND status='active' LIMIT 1").bind(customerId).first<any>();
  const r=await db.prepare(`SELECT l.*, (SELECT p.reference FROM payment_checkouts p WHERE p.analytics_payment_link_id=l.id ORDER BY p.created_at DESC,p.id DESC LIMIT 1) AS latest_reference,
  (SELECT p.status FROM payment_checkouts p WHERE p.analytics_payment_link_id=l.id ORDER BY p.created_at DESC,p.id DESC LIMIT 1) AS latest_status,
  (SELECT p.reference FROM payment_checkouts p WHERE p.analytics_payment_link_id=l.id AND p.status='pending' LIMIT 1) AS pending_reference
  FROM growth_analytics_payment_links l WHERE customer_id=? ORDER BY created_at DESC,id DESC LIMIT 30`).bind(customerId).all<any>();
  return json({links:(r.results??[]).map(l=>({...l,url:domain?.hostname?"https://"+domain.hostname+"/?analyticsPay="+l.id:null}))});
 }
 if(!["POST","PATCH"].includes(request.method))return json({error:"method_not_allowed"},405);
 const b=await request.json<any>().catch(()=>null);
 if(typeof b?.customerId!=="string"||!b.customerId||b.customerId.length>160||!validId(b.linkId))return json({error:"invalid_analytics_payment_link"},400);
 if(request.method==="PATCH"&&b.action==="release_pending"){
  if(typeof b.reference!=="string"||!b.reference||b.reference.length>80||b.confirmed!==true||typeof b.reason!=="string"||!b.reason.trim()||b.reason.length>500)return json({error:"invalid_analytics_payment_reconciliation"},400);
  // Explicit verified provider check by Ops; do not assert funds failed or discard late success.
  // Only mark the scoped old checkout recoverable, leaving verified settlement authoritative.
  const result=await db.batch([
   db.prepare(`UPDATE payment_checkouts SET status='failed' WHERE reference=? AND customer_id=? AND analytics_payment_link_id=? AND status='pending' AND created_at<=unixepoch()-900`).bind(b.reference,b.customerId,b.linkId),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at) SELECT ?,'operator',?,?,'growth.analytics.payment_link.pending_released','analytics_payment_link',?,?,unixepoch() WHERE changes()>0").bind(uid(),operatorId,b.customerId,b.linkId,JSON.stringify({reference:b.reference,reason:b.reason.trim()}))
  ]);
  return Number(result[0]?.meta.changes||0)?json({ok:true}):json({error:"analytics_payment_reconciliation_unavailable"},409);
 }
 if(request.method==="PATCH"){
  const result=await db.batch([
   db.prepare("UPDATE growth_analytics_payment_links SET revoked_at=unixepoch() WHERE id=? AND customer_id=? AND revoked_at IS NULL AND paid_at IS NULL").bind(b.linkId,b.customerId),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'operator',?,?,'growth.analytics.payment_link.revoked','analytics_payment_link',?,unixepoch() WHERE changes()>0").bind(uid(),operatorId,b.customerId,b.linkId)
  ]);
  return Number(result[0]?.meta.changes||0)>0?json({ok:true}):json({error:"analytics_payment_link_unavailable"},409);
 }
 if(!int(b.events,1,1000000000)||!int(b.amountMinor,1,10000000)||!methods.includes(b.method)||!int(b.validHours,1,168))return json({error:"invalid_analytics_payment_link"},400);
 const domain=await db.prepare("SELECT hostname FROM customer_domains WHERE customer_id=? AND is_primary=1 AND status='active' LIMIT 1").bind(b.customerId).first<any>();
 if(!domain?.hostname)return json({error:"analytics_workspace_domain_unavailable"},409);
 await db.batch([
  db.prepare(`INSERT OR IGNORE INTO growth_analytics_payment_links(id,customer_id,operator_id,period,events,amount_minor,atoms,method,created_at,expires_at)
   SELECT ?,f.customer_id,?,strftime('%Y-%m','now'),?,?,?,?,unixepoch(),MIN(unixepoch()+?,unixepoch('now','start of month','+1 month')) FROM feature_policy f JOIN customers c ON c.id=f.customer_id JOIN credit_accounts a ON a.customer_id=f.customer_id
   WHERE f.customer_id=? AND ${ready} AND (?<>'mkredit' OR f.growth_analytics_wallet_enabled=1)`).bind(b.linkId,operatorId,b.events,b.amountMinor,b.amountMinor*100000,b.method,b.validHours*3600,b.customerId,b.method),
  db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'operator',?,?,'growth.analytics.payment_link.created','analytics_payment_link',?,unixepoch() WHERE changes()>0").bind(uid(),operatorId,b.customerId,b.linkId)
 ]);
 const l=await db.prepare("SELECT * FROM growth_analytics_payment_links WHERE id=? AND customer_id=?").bind(b.linkId,b.customerId).first<any>();
 if(!l||Number(l.events)!==b.events||Number(l.amount_minor)!==b.amountMinor||l.method!==b.method)return json({error:"analytics_payment_link_unavailable"},409);
 return json({link:{...l,url:"https://"+domain.hostname+"/?analyticsPay="+l.id}},201);
}
export async function readAnalyticsPaymentLink(db:D1Database,session:Session,linkId:string){
 if(session.role!=="owner"||!validId(linkId))return null;
 return db.prepare(`SELECT l.*,f.growth_analytics_wallet_enabled AS wallet_enabled,a.balance AS balance_atoms,
 iif(${ready},1,0) AS entitled,iif(l.period=strftime('%Y-%m','now') AND l.expires_at>unixepoch(),1,0) AS current,
 p.reference AS pending_reference,p.provider AS pending_provider,p.user_id AS pending_user_id,p.analytics_checkout_json AS pending_json,
 EXISTS(SELECT 1 FROM payment_checkouts paid WHERE paid.analytics_payment_link_id=l.id AND paid.status='paid' AND paid.id IS NOT l.paid_checkout_id) AS funded_as_mkredit
 FROM growth_analytics_payment_links l JOIN feature_policy f ON f.customer_id=l.customer_id JOIN customers c ON c.id=l.customer_id JOIN credit_accounts a ON a.customer_id=l.customer_id
 LEFT JOIN payment_checkouts p ON p.analytics_payment_link_id=l.id AND p.status='pending'
 WHERE l.id=? AND l.customer_id=?`).bind(linkId,session.customerId).first<any>();
}
export function analyticsPaymentLinkAvailable(l:any){return Boolean(l&&Number(l.entitled)===1&&Number(l.current)===1&&l.paid_at==null&&l.revoked_at==null)}
export function analyticsPaymentLinkMethods(l:any,available:string[]){
 if(!analyticsPaymentLinkAvailable(l))return [];
 return [...(Number(l.wallet_enabled)===1?["mkredit"]:[]),...available].filter(m=>l.method==="any"||l.method===m);
}
export function ownerPaymentLinkProjection(l:any,available:string[]){
 return {id:l.id,events:Number(l.events),amountMinor:Number(l.amount_minor),mkredit:Number(l.atoms)/10000,period:l.period,expiresAt:l.expires_at,
 status:l.paid_at!=null?"paid":l.revoked_at!=null?"revoked":!analyticsPaymentLinkAvailable(l)?"unavailable":l.pending_reference?"pending":"available",
 methods:analyticsPaymentLinkMethods(l,available),balanceAtoms:Number(l.balance_atoms),pendingReference:l.pending_reference??null,pendingProvider:l.pending_provider??null,fundedAsMkredit:Number(l.funded_as_mkredit)===1};
}
export async function purchaseAnalyticsPaymentLink(db:D1Database,session:Session,linkId:string){
 if(session.role!=="owner"||!validId(linkId))return json({error:"owner_required"},403);
 try{
 await db.prepare(`UPDATE growth_analytics_payment_links SET paid_at=unixepoch(),paid_method='mkredit' WHERE id=? AND customer_id=? AND paid_at IS NULL AND (method='any' OR method='mkredit')`).bind(linkId,session.customerId).run();
 }catch(e){const msg=String(e);for(const code of ["analytics_payment_link_unavailable","analytics_insufficient_balance"])if(msg.includes(code))return json({error:code},409);throw e}
 const l=await readAnalyticsPaymentLink(db,session,linkId);
 return l?.paid_at!=null?json({ok:true,offer:ownerPaymentLinkProjection(l,[])}):json({error:"analytics_payment_link_unavailable"},409);
}
/** Atomic checkout reservation; retries cannot start a second pending provider invoice. */
export async function insertAnalyticsLinkCheckout(db:D1Database,input:{id:string;customerId:string;userId:string;reference:string;provider:string;credits:number;amountMinor:number;linkId:string;at:number}){
 const r=await db.prepare(`INSERT OR IGNORE INTO payment_checkouts(id,customer_id,user_id,reference,provider,credits,canonical_amount_minor,canonical_currency,status,created_at,purchase_type,analytics_payment_link_id)
 SELECT ?,l.customer_id,?,?,?,l.atoms,l.amount_minor,'USD','pending',?,'topup',l.id
 FROM growth_analytics_payment_links l JOIN feature_policy f ON f.customer_id=l.customer_id JOIN customers c ON c.id=l.customer_id JOIN credit_accounts a ON a.customer_id=l.customer_id
 WHERE l.id=? AND l.customer_id=? AND l.paid_at IS NULL AND l.revoked_at IS NULL AND l.expires_at>unixepoch() AND l.period=strftime('%Y-%m','now')
 AND (l.method='any' OR l.method=?) AND l.amount_minor=? AND l.atoms=? AND ${ready}
 AND NOT EXISTS(SELECT 1 FROM payment_checkouts p WHERE p.analytics_payment_link_id=l.id AND p.status='pending')`).bind(input.id,input.userId,input.reference,input.provider,input.at,input.linkId,input.customerId,input.provider,input.amountMinor,input.credits).run();
 return Number(r.meta.changes||0)>0;
}

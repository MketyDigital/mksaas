import {handleAnalyticsBackfillOps} from "./analytics-backfill.ts";
import {handleAnalyticsAllowanceOwner,handleAnalyticsAllowanceOps} from "./analytics-allowance.ts";
/** Customer/workspace commercial controls; exact USD cents and existing MKredit atoms. */
type Session={customerId:string;userId:string;role:"owner"|"admin"|"member"};
const now=()=>Math.floor(Date.now()/1000);
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const validInt=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const id=()=>crypto.randomUUID().replaceAll("-","");
export function analyticsPurchasePrice(rateMinor:number,events:number){
 if(!validInt(rateMinor,1,1000000)||!validInt(events,100000,100000000)||events%100000)throw Error("invalid_analytics_purchase");
 const numerator=BigInt(rateMinor)*BigInt(events);
 if(numerator%1000000n!==0n)throw Error("analytics_price_not_exact_cents");
 const amountMinor=Number(numerator/1000000n),atoms=amountMinor*100000;
 if(!Number.isSafeInteger(atoms)||amountMinor<=0)throw Error("invalid_analytics_purchase");
 return {amountMinor,atoms,mkredit:atoms/10000};
}
export async function analyticsUsage(db:D1Database,customerId:string){
 const r=await db.prepare(`SELECT f.growth_analytics_enabled AS entitled,f.growth_analytics_paused AS paused,
 f.growth_analytics_monthly_limit AS included,f.growth_analytics_price_minor AS rateMinor,f.growth_analytics_wallet_enabled AS walletEnabled,f.growth_analytics_source_limit AS sourceLimit,f.growth_analytics_resource_limit AS resourceLimit,
 COALESCE(m.used,0) AS used,COALESCE(m.manual_used,0) AS manualUsed,COALESCE(m.extra,0) AS extra,COALESCE(a.balance,0) AS balanceAtoms,
 strftime('%Y-%m','now') AS period,unixepoch('now','start of month','+1 month') AS resetsAt
 FROM feature_policy f LEFT JOIN growth_analytics_months m ON m.customer_id=f.customer_id AND m.period=strftime('%Y-%m','now')
 LEFT JOIN credit_accounts a ON a.customer_id=f.customer_id WHERE f.customer_id=?`).bind(customerId).first<any>();
 if(!r)return null;
 const total=Math.max(0,Number(r.included)+Number(r.extra)),remaining=Math.max(0,total-Number(r.used));
 return {...r,total,remaining,observedUsed:Number(r.used)-Number(r.manualUsed),state:!r.entitled?"disabled":r.paused?"operator_paused":remaining===0?"quota_exhausted":"active"};
}
/** Customer projection intentionally omits included/adjustment breakdown and Ops controls. */
export function customerAnalyticsUsage(usage:any,role:string){
 if(!usage)return null;
 const {period,used,total,remaining,state,rateMinor,walletEnabled,resetsAt}=usage;
 return {period,used,total,remaining,state,rateMinor,resetsAt,walletEnabled:role==="owner"?walletEnabled:0,...(role==="owner"?{balanceAtoms:usage.balanceAtoms}:{})};
}
export async function handleAnalyticsCommercialOps(request:Request,db:D1Database,operatorId:string):Promise<Response|null>{
 const backfill=await handleAnalyticsBackfillOps(request,db,operatorId);if(backfill)return backfill;
 const allowance=await handleAnalyticsAllowanceOps(request,db,operatorId);if(allowance)return allowance;
 const path=new URL(request.url).pathname;
 if(path!=="/api/ops/growth-analytics-policy"&&path!=="/api/ops/growth-analytics-grant")return null;
 if(request.method==="GET"&&path.endsWith("policy")){
  const customerId=new URL(request.url).searchParams.get("customerId")||"";
  const usage=await analyticsUsage(db,customerId);return usage?json({usage}):json({error:"customer_not_found"},404);
 }
 if(request.method!=="PATCH"&&!(request.method==="POST"&&path.endsWith("grant")))return json({error:"method_not_allowed"},405);
 const b=await request.json<any>().catch(()=>null);
 if(typeof b?.customerId!=="string"||!b.customerId||b.customerId.length>160)return json({error:"invalid_customer"},400);
 if(path.endsWith("grant")){
  const kind=b.kind??"allowance",expectedPeriod=b.expectedPeriod??null;
  if(!["allowance","usage"].includes(kind)||(kind==="usage"&&(!validInt(b.events,1,1000000000)||typeof expectedPeriod!=="string"))||(expectedPeriod!==null&&(typeof expectedPeriod!=="string"||!/^\d{4}-(0[1-9]|1[0-2])$/.test(expectedPeriod))))return json({error:"invalid_analytics_adjustment"},400);
  if(request.method!=="POST"||!validInt(b.events,-1000000000,1000000000)||b.events===0||typeof b.reason!=="string"||!b.reason.trim()||b.reason.length>500||typeof b.requestId!=="string"||! /^[a-zA-Z0-9_-]{16,80}$/.test(b.requestId))return json({error:"invalid_analytics_grant"},400);
  const grantId=b.customerId+":"+b.requestId;
  // Check the idempotency key before attempting a negative adjustment: a replay must
  // not re-evaluate a balance that was already reduced by the original transaction.
  try{
   await db.prepare(`INSERT OR IGNORE INTO growth_analytics_grants(id,customer_id,period,adjustment_kind,events,operator_id,reason,created_at)
    SELECT ?,customer_id,strftime('%Y-%m','now'),?,?,?,?,? FROM feature_policy WHERE customer_id=? AND growth_analytics_enabled=1
    AND (? IS NULL OR strftime('%Y-%m','now')=?) AND NOT EXISTS(SELECT 1 FROM growth_analytics_grants WHERE id=?)`).bind(grantId,kind,b.events,operatorId,b.reason.trim(),now(),b.customerId,expectedPeriod,expectedPeriod,grantId).run();
  }catch(e){if(String(e).includes("analytics_adjustment_exceeds_unused"))return json({error:"analytics_adjustment_exceeds_unused"},409);throw e}
  const grant=await db.prepare("SELECT id,events,period,reason,adjustment_kind,allowance_before,allowance_after,used_before,used_after FROM growth_analytics_grants WHERE id=? AND customer_id=?").bind(grantId,b.customerId).first<any>();
  return grant&&Number(grant.events)===b.events&&grant.reason===b.reason.trim()&&grant.adjustment_kind===kind&&(expectedPeriod===null||grant.period===expectedPeriod)?json({ok:true,grant}):json({error:"analytics_grant_not_applied"},409);
 }
 if(!validInt(b.monthlyLimit,0,1000000000)||!validInt(b.rateMinor,1,1000000)||typeof b.paused!=="boolean"||typeof b.walletEnabled!=="boolean"||(b.sourceLimit!==undefined&&!validInt(b.sourceLimit,0,50))||(b.resourceLimit!==undefined&&!validInt(b.resourceLimit,0,50)))return json({error:"invalid_analytics_policy"},400);
 const at=now(),p=b.paused?1:0,w=b.walletEnabled?1:0;
 await db.batch([
  db.prepare(`UPDATE feature_policy SET growth_analytics_monthly_limit=?,growth_analytics_price_minor=?,growth_analytics_paused=?,growth_analytics_wallet_enabled=?,growth_analytics_source_limit=COALESCE(?,growth_analytics_source_limit),growth_analytics_resource_limit=COALESCE(?,growth_analytics_resource_limit),updated_at=?
   WHERE customer_id=? AND (growth_analytics_monthly_limit<>? OR growth_analytics_price_minor<>? OR growth_analytics_paused<>? OR growth_analytics_wallet_enabled<>? OR (? IS NOT NULL AND growth_analytics_source_limit<>?) OR (? IS NOT NULL AND growth_analytics_resource_limit<>?))`)
   .bind(b.monthlyLimit,b.rateMinor,p,w,b.sourceLimit??null,b.resourceLimit??null,at,b.customerId,b.monthlyLimit,b.rateMinor,p,w,b.sourceLimit??null,b.sourceLimit??null,b.resourceLimit??null,b.resourceLimit??null),
  db.prepare(`INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at)
   SELECT ?,'operator',?,?,'growth.analytics.policy.updated','customer',?,?,? WHERE changes()>0`).bind(id(),operatorId,b.customerId,b.customerId,JSON.stringify({monthlyLimit:b.monthlyLimit,rateMinor:b.rateMinor,paused:b.paused,walletEnabled:b.walletEnabled,sourceLimit:b.sourceLimit??null,resourceLimit:b.resourceLimit??null}),at)
 ]);
 const usage=await analyticsUsage(db,b.customerId);return usage?json({ok:true,usage}):json({error:"customer_not_found"},404);
}
export async function handleAnalyticsWalletApi(request:Request,db:D1Database,session:Session):Promise<Response|null>{
 const allowance=await handleAnalyticsAllowanceOwner(request,db,session);if(allowance)return allowance;
 const path=new URL(request.url).pathname;
 if(!["/api/growth/analytics/usage","/api/growth/analytics/quote","/api/growth/analytics/purchase"].includes(path))return null;
 if(!["owner","admin"].includes(session.role))return json({error:"forbidden"},403);
 if(path.endsWith("usage")){
  if(request.method!=="GET")return json({error:"method_not_allowed"},405);
  const usage=await analyticsUsage(db,session.customerId);
  if(!usage?.entitled)return json({error:"growth_analytics_not_entitled"},403);
  return json({usage:customerAnalyticsUsage(usage,session.role)});
 }
 if(session.role!=="owner")return json({error:"owner_required"},403);
 if(request.method!=="POST")return json({error:"method_not_allowed"},405);
 const b=await request.json<any>().catch(()=>null);
 if(path.endsWith("quote")){
  const usage=await analyticsUsage(db,session.customerId);
  if(!usage?.entitled||!usage.walletEnabled)return json({error:"analytics_purchase_not_allowed"},403);
  let price;try{price=analyticsPurchasePrice(Number(usage.rateMinor),b?.events)}catch{return json({error:"invalid_analytics_purchase"},400)}
  const quoteId=id(),at=now();
  const result=await db.prepare(`INSERT INTO growth_analytics_quotes(id,customer_id,owner_id,period,events,rate_minor,amount_minor,atoms,created_at,expires_at)
   SELECT ?,f.customer_id,?,strftime('%Y-%m','now'),?,?,?, ?,?,? FROM feature_policy f JOIN customers c ON c.id=f.customer_id AND c.status='active'
   WHERE f.customer_id=? AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.growth_analytics_wallet_enabled=1 AND f.growth_analytics_price_minor=? AND strftime('%Y-%m','now')=?`)
   .bind(quoteId,session.userId,b.events,usage.rateMinor,price.amountMinor,price.atoms,at,at+600,session.customerId,usage.rateMinor,usage.period).run();
  if(!Number(result.meta.changes||0))return json({error:"analytics_quote_unavailable"},409);
  return json({quoteId,events:b.events,period:usage.period,expiresAt:at+600,...price,balanceAtoms:usage.balanceAtoms},201);
 }
 if(typeof b?.quoteId!=="string"||! /^[a-f0-9]{32}$/.test(b.quoteId)||b.confirmed!==true)return json({error:"analytics_confirmation_required"},400);
 try{
  await db.prepare("UPDATE growth_analytics_quotes SET purchased_at=unixepoch() WHERE id=? AND customer_id=? AND owner_id=? AND purchased_at IS NULL").bind(b.quoteId,session.customerId,session.userId).run();
 }catch(e){
  const msg=String(e);
  for(const code of ["analytics_quote_invalid","analytics_purchase_not_allowed","analytics_insufficient_balance"])if(msg.includes(code))return json({error:code},409);
  throw e;
 }
 const receipt=await db.prepare("SELECT id,events,period,amount_minor,atoms,purchased_at,balance_after FROM growth_analytics_quotes WHERE id=? AND customer_id=? AND owner_id=? AND purchased_at IS NOT NULL").bind(b.quoteId,session.customerId,session.userId).first<any>();
 return receipt?json({ok:true,receipt}):json({error:"analytics_quote_not_found"},404);
}
export async function purgeAnalyticsQuotes(db:D1Database,at=now()){
 await db.prepare("DELETE FROM growth_analytics_quotes WHERE id IN (SELECT id FROM growth_analytics_quotes WHERE purchased_at IS NULL AND request_id IS NULL AND expires_at<? ORDER BY expires_at LIMIT 1000)").bind(at-86400).run();
}

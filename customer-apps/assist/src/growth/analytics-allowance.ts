import {listAnalyticsNotices} from "./analytics-notices.ts";
/** Operator-issued custom allowance offers, using the existing exact MKredit settlement.
 * No direct external checkout or unverified external payment acknowledgement. */
type Session={customerId:string;userId:string;role:"owner"|"admin"|"member"};
const now=()=>Math.floor(Date.now()/1000);
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const uid=()=>crypto.randomUUID().replaceAll("-","");
const validId=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{32}$/.test(v);
const int=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
export async function analyticsAllowanceHistory(db:D1Database,customerId:string){
 const [requests,quotes,grants]=await db.batch([
  db.prepare(`SELECT r.id,r.owner_id,r.period,r.events,r.status,r.created_at,r.decided_at,r.note,q.id AS quote_id,q.amount_minor,q.atoms,q.expires_at,q.purchased_at
  FROM growth_analytics_allowance_requests r LEFT JOIN growth_analytics_quotes q ON q.request_id=r.id
  WHERE r.customer_id=? ORDER BY r.created_at DESC,r.id DESC LIMIT 30`).bind(customerId),
  db.prepare("SELECT id,request_id,period,events,amount_minor,atoms,purchased_at,balance_after FROM growth_analytics_quotes WHERE customer_id=? AND purchased_at IS NOT NULL ORDER BY created_at DESC LIMIT 30").bind(customerId),
  db.prepare("SELECT id,period,events,reason,operator_id,adjustment_kind,allowance_before,allowance_after,used_before,used_after,created_at FROM growth_analytics_grants WHERE customer_id=? ORDER BY created_at DESC,id DESC LIMIT 30").bind(customerId)
 ]);
 return {requests:requests.results??[],purchases:quotes.results??[],grants:grants.results??[],notices:await listAnalyticsNotices(db,customerId),limit:30};
}
export async function handleAnalyticsAllowanceOwner(request:Request,db:D1Database,session:Session):Promise<Response|null>{
 const path=new URL(request.url).pathname;
 if(path!=="/api/growth/analytics/allowance-requests")return null;
 if(!["owner","admin"].includes(session.role))return json({error:"forbidden"},403);
 if(request.method==="GET"){
  const f=await db.prepare("SELECT growth_analytics_enabled AS enabled FROM feature_policy WHERE customer_id=?").bind(session.customerId).first<any>();
  if(Number(f?.enabled)!==1)return json({error:"growth_analytics_not_entitled"},403);
  // Owner sees only their current request/active offer, not internal history, actors,
  // reasons for adjustments, past transactions or Telegram delivery diagnostics.
  if(session.role!=="owner")return json({error:"owner_required"},403);
  const result=await db.prepare(`SELECT r.id,r.period,r.events,r.status,r.note,q.id AS quote_id,q.amount_minor,q.atoms,q.expires_at
   FROM growth_analytics_allowance_requests r LEFT JOIN growth_analytics_quotes q ON q.request_id=r.id
   WHERE r.customer_id=? AND r.owner_id=? AND r.period=strftime('%Y-%m','now')
   AND (r.status='requested' OR (r.status='quoted' AND q.purchased_at IS NULL AND q.expires_at>unixepoch()))
   ORDER BY r.created_at DESC,r.id DESC LIMIT 10`).bind(session.customerId,session.userId).all<any>();
  return json({requests:result.results??[]});
 }
 if(session.role!=="owner")return json({error:"owner_required"},403);
 if(request.method!=="POST")return json({error:"method_not_allowed"},405);
 const b=await request.json<any>().catch(()=>null);
 if(!int(b?.events,100000,100000000)||b.events%100000||!validId(b.requestId))return json({error:"invalid_analytics_allowance_request"},400);
 const at=now();
 await db.prepare(`INSERT OR IGNORE INTO growth_analytics_allowance_requests(id,customer_id,owner_id,period,events,created_at)
 SELECT ?,f.customer_id,?,strftime('%Y-%m','now'),?,? FROM feature_policy f JOIN customers c ON c.id=f.customer_id AND c.status='active'
 WHERE f.customer_id=? AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1`).bind(b.requestId,session.userId,b.events,at,session.customerId).run();
 const r=await db.prepare("SELECT id,events,period,status FROM growth_analytics_allowance_requests WHERE id=? AND customer_id=? AND owner_id=?").bind(b.requestId,session.customerId,session.userId).first<any>();
 return r&&Number(r.events)===b.events?json({ok:true,request:r}):json({error:"analytics_request_pending_or_not_allowed"},409);
}
export async function handleAnalyticsAllowanceOps(request:Request,db:D1Database,operatorId:string):Promise<Response|null>{
 const url=new URL(request.url),path=url.pathname;
 if(path!=="/api/ops/growth-analytics-allowance-requests")return null;
 if(request.method==="GET"){
  const customerId=url.searchParams.get("customerId");
  if(!customerId||customerId.length>160)return json({error:"invalid_customer"},400);
  return json(await analyticsAllowanceHistory(db,customerId));
 }
 if(request.method!=="POST")return json({error:"method_not_allowed"},405);
 const b=await request.json<any>().catch(()=>null);
 if(typeof b?.customerId!=="string"||!b.customerId||b.customerId.length>160||!validId(b.requestId)||!["quote","decline"].includes(b.decision)||typeof b.note!=="string"||b.note.length>500)return json({error:"invalid_analytics_offer"},400);
 if(b.decision==="quote"&&(!int(b.amountMinor,1,100000000)||!validId(b.quoteId)))return json({error:"invalid_analytics_offer"},400);
 const r=await db.prepare("SELECT * FROM growth_analytics_allowance_requests WHERE id=? AND customer_id=?").bind(b.requestId,b.customerId).first<any>();
 if(!r)return json({error:"analytics_request_not_found"},404);
 const at=now(),note=b.note.trim();
 if(b.decision==="decline"){
  const result=await db.batch([
   db.prepare("UPDATE growth_analytics_allowance_requests SET status='declined',operator_id=?,decided_at=?,note=? WHERE id=? AND customer_id=? AND status IN ('requested','quoted') AND NOT EXISTS(SELECT 1 FROM growth_analytics_quotes q WHERE q.request_id=growth_analytics_allowance_requests.id AND q.purchased_at IS NOT NULL)").bind(operatorId,at,note,b.requestId,b.customerId),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'operator',?,?,'growth.analytics.request.declined','analytics_request',?,? WHERE changes()>0").bind(uid(),operatorId,b.customerId,b.requestId,at)
  ]);
  return Number(result[0]?.meta.changes||0)?json({ok:true}):json({error:"analytics_request_already_decided"},409);
 }
 // Exact custom USD amount; the standard rate is informational for custom offers.
 // Owner confirms the stored quote in the SAME existing wallet purchase endpoint.
 const expiry=at+86400,atoms=b.amountMinor*100000;
 const result=await db.batch([
  db.prepare(`INSERT OR IGNORE INTO growth_analytics_quotes(id,customer_id,owner_id,period,events,rate_minor,request_id,amount_minor,atoms,created_at,expires_at)
   SELECT ?,r.customer_id,r.owner_id,r.period,r.events,f.growth_analytics_price_minor,r.id,?,?,?,?
   FROM growth_analytics_allowance_requests r JOIN feature_policy f ON f.customer_id=r.customer_id JOIN customers c ON c.id=r.customer_id AND c.status='active'
   WHERE r.id=? AND r.customer_id=? AND r.status='requested' AND r.period=strftime('%Y-%m','now') AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1 AND f.growth_analytics_wallet_enabled=1`).bind(b.quoteId,b.amountMinor,atoms,at,expiry,b.requestId,b.customerId),
  db.prepare("UPDATE growth_analytics_allowance_requests SET status='quoted',operator_id=?,decided_at=?,note=? WHERE id=? AND customer_id=? AND status='requested' AND EXISTS(SELECT 1 FROM growth_analytics_quotes q WHERE q.id=? AND q.request_id=growth_analytics_allowance_requests.id AND q.customer_id=growth_analytics_allowance_requests.customer_id)").bind(operatorId,at,note,b.requestId,b.customerId,b.quoteId),
  db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at) SELECT ?,'operator',?,?,'growth.analytics.request.quoted','analytics_request',?,?,? WHERE changes()>0").bind(uid(),operatorId,b.customerId,b.requestId,JSON.stringify({quoteId:b.quoteId,amountMinor:b.amountMinor,events:r.events}),at)
 ]);
 const q=await db.prepare("SELECT id,amount_minor,atoms,expires_at,events FROM growth_analytics_quotes WHERE id=? AND request_id=? AND customer_id=?").bind(b.quoteId,b.requestId,b.customerId).first<any>();
 return q&&Number(q.amount_minor)===b.amountMinor?json({ok:true,quote:q}):json({error:"analytics_request_not_quotable"},409);
}

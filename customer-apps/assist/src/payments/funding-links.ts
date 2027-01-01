type Session={customerId:string;userId:string;role:string};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const uid=()=>crypto.randomUUID().replaceAll("-","");
const validId=(s:unknown):s is string=>typeof s==="string"&&/^[a-f0-9]{32}$/.test(s);
const validCustomer=(s:unknown):s is string=>typeof s==="string"&&s.length>0&&s.length<=160;
const integer=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const methods=["any","nowpayments","flutterwave","kora"];
const ready="c.status='active' AND cp.topup_enabled=1";
const projection="l.*,EXISTS(SELECT 1 FROM payment_checkouts p WHERE p.funding_link_id=l.id AND p.status='paid') AS paid,(SELECT p.reference FROM payment_checkouts p WHERE p.funding_link_id=l.id AND p.status='pending' LIMIT 1) AS pending_reference,(SELECT p.provider FROM payment_checkouts p WHERE p.funding_link_id=l.id AND p.status='pending' LIMIT 1) AS pending_provider";
const portalUrl=(domain:string,id:string)=>"https://"+domain+"/?fundingPay="+id;
export async function handleFundingLinksOps(request:Request,db:D1Database,operatorId:string):Promise<Response|null>{
 const u=new URL(request.url);if(u.pathname!=="/api/ops/mkredit-funding-links")return null;
 if(request.method==="GET"){
  const customerId=u.searchParams.get("customerId");
  if(!validCustomer(customerId))return json({error:"invalid_customer"},400);
  const domain=await db.prepare("SELECT hostname FROM customer_domains WHERE customer_id=? AND is_primary=1 AND status='active' LIMIT 1").bind(customerId).first<any>();
  const rows=await db.prepare("SELECT "+projection+" FROM mkredit_funding_links l WHERE l.customer_id=? ORDER BY l.created_at DESC,l.id DESC LIMIT 30").bind(customerId).all<any>();
  return json({links:(rows.results??[]).map(l=>({...l,url:domain?.hostname?portalUrl(domain.hostname,l.id):null}))});
 }
 if(!["POST","PATCH"].includes(request.method))return json({error:"method_not_allowed"},405);
 const b=await request.json<any>().catch(()=>null);
 if(!validCustomer(b?.customerId)||!validId(b?.linkId))return json({error:"invalid_funding_link"},400);
 if(request.method==="PATCH"){
  if(b.action==="release_pending"){
   if(b.confirmed!==true||typeof b.reference!=="string"||b.reference.length>80||!b.reference||typeof b.reason!=="string"||!b.reason.trim()||b.reason.length>500)return json({error:"invalid_funding_reconciliation"},400);
   const r=await db.batch([
    db.prepare("UPDATE payment_checkouts SET status='failed' WHERE funding_link_id=? AND customer_id=? AND reference=? AND status='pending' AND created_at<=unixepoch()-900").bind(b.linkId,b.customerId,b.reference),
    db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at) SELECT ?,'operator',?,?,'funding.link.pending_released','funding_link',?,?,unixepoch() WHERE changes()>0").bind(uid(),operatorId,b.customerId,b.linkId,JSON.stringify({reference:b.reference,reason:b.reason.trim()}))
   ]);
   return Number(r[0]?.meta.changes)>0?json({ok:true}):json({error:"funding_reconciliation_unavailable"},409);
  }
  if(b.action!=="revoke")return json({error:"invalid_funding_link_action"},400);
  const r=await db.batch([
   db.prepare("UPDATE mkredit_funding_links SET revoked_at=unixepoch() WHERE id=? AND customer_id=? AND revoked_at IS NULL AND NOT EXISTS(SELECT 1 FROM payment_checkouts p WHERE p.funding_link_id=mkredit_funding_links.id AND p.status='paid')").bind(b.linkId,b.customerId),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'operator',?,?,'funding.link.revoked','funding_link',?,unixepoch() WHERE changes()>0").bind(uid(),operatorId,b.customerId,b.linkId)
  ]);
  return Number(r[0]?.meta.changes)>0?json({ok:true}):json({error:"funding_link_unavailable"},409);
 }
 if(!integer(b.amountMinor,100,10000000)||!integer(b.validHours,1,168)||!methods.includes(b.method))return json({error:"invalid_funding_link"},400);
 const domain=await db.prepare("SELECT hostname FROM customer_domains WHERE customer_id=? AND is_primary=1 AND status='active' LIMIT 1").bind(b.customerId).first<any>();
 if(!domain?.hostname)return json({error:"funding_workspace_domain_unavailable"},409);
 await db.batch([
  db.prepare("INSERT OR IGNORE INTO mkredit_funding_links(id,customer_id,operator_id,amount_minor,method,valid_hours,created_at,expires_at) SELECT ?,c.id,?,?,?,?,unixepoch(),unixepoch()+?*3600 FROM customers c JOIN commercial_policy cp ON cp.customer_id=c.id JOIN credit_accounts a ON a.customer_id=c.id WHERE c.id=? AND "+ready).bind(b.linkId,operatorId,b.amountMinor,b.method,b.validHours,b.validHours,b.customerId),
  db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'operator',?,?,'funding.link.created','funding_link',?,unixepoch() WHERE changes()>0").bind(uid(),operatorId,b.customerId,b.linkId)
 ]);
 const l=await db.prepare("SELECT * FROM mkredit_funding_links WHERE id=? AND customer_id=?").bind(b.linkId,b.customerId).first<any>();
 if(!l||Number(l.amount_minor)!==b.amountMinor||Number(l.valid_hours)!==b.validHours||l.method!==b.method)return json({error:"funding_link_unavailable"},409);
 return json({link:{...l,url:portalUrl(domain.hostname,l.id)}},201);
}
export async function readFundingLink(db:D1Database,session:Session,linkId:string){
 if(session.role!=="owner"||!validId(linkId))return null;
 return db.prepare("SELECT "+projection+",iif("+ready+",1,0) AS enabled,iif(l.expires_at>unixepoch(),1,0) AS current,p.user_id AS pending_user_id,p.funding_checkout_json AS pending_json FROM mkredit_funding_links l JOIN customers c ON c.id=l.customer_id JOIN commercial_policy cp ON cp.customer_id=l.customer_id JOIN credit_accounts a ON a.customer_id=l.customer_id LEFT JOIN payment_checkouts p ON p.funding_link_id=l.id AND p.status='pending' WHERE l.id=? AND l.customer_id=?").bind(linkId,session.customerId).first<any>();
}
export function fundingLinkMethods(l:any,available:string[]){
 if(!l||Number(l.paid)===1||l.revoked_at!=null||Number(l.enabled)!==1||Number(l.current)!==1)return [];
 return available.filter(m=>methods.slice(1).includes(m)&&(l.method==="any"||l.method===m)&&(!l.pending_reference||l.pending_provider===m));
}
export function fundingLinkProjection(l:any,available:string[]){
 return {id:l.id,amountMinor:Number(l.amount_minor),mkredit:Number(l.amount_minor)*10,expiresAt:l.expires_at,
 status:Number(l.paid)===1?"paid":l.revoked_at!=null?"revoked":Number(l.enabled)!==1||Number(l.current)!==1?"unavailable":l.pending_reference?"pending":"available",
 methods:fundingLinkMethods(l,available),pendingReference:l.pending_reference??null,pendingProvider:l.pending_provider??null};
}
export async function insertFundingLinkCheckout(db:D1Database,input:{id:string;customerId:string;userId:string;reference:string;provider:string;credits:number;amountMinor:number;linkId:string;at:number}){
 if(!methods.slice(1).includes(input.provider))return false;
 const r=await db.prepare("INSERT OR IGNORE INTO payment_checkouts(id,customer_id,user_id,reference,provider,credits,canonical_amount_minor,canonical_currency,status,created_at,purchase_type,funding_link_id) SELECT ?,l.customer_id,?,?,?,l.amount_minor*100000,l.amount_minor,'USD','pending',?,'topup',l.id FROM mkredit_funding_links l JOIN customers c ON c.id=l.customer_id JOIN commercial_policy cp ON cp.customer_id=l.customer_id JOIN credit_accounts a ON a.customer_id=l.customer_id WHERE l.id=? AND l.customer_id=? AND l.revoked_at IS NULL AND l.expires_at>unixepoch() AND "+ready+" AND (l.method='any' OR l.method=?) AND l.amount_minor=? AND l.amount_minor*100000=? AND NOT EXISTS(SELECT 1 FROM payment_checkouts p WHERE p.funding_link_id=l.id AND p.status IN ('pending','paid'))").bind(input.id,input.userId,input.reference,input.provider,input.at,input.linkId,input.customerId,input.provider,input.amountMinor,input.credits).run();
 return Number(r.meta.changes||0)>0;
}

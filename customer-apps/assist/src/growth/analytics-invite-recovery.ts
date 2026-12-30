/** Explicit Ops reconciliation for uncertain Telegram invite creation.
 * No automatic retries, no replay of customer actions, no list-all Telegram calls.
 */
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const uid=()=>crypto.randomUUID().replaceAll("-","");
export async function handleAnalyticsInviteReconciliation(request:Request,db:D1Database,operatorId:string):Promise<Response|null>{
 const url=new URL(request.url);if(url.pathname!=="/api/ops/growth-analytics-invite-reconciliation")return null;
 if(request.method==="GET"){
  const customerId=url.searchParams.get("customerId");
  if(!customerId||customerId.length>160)return json({error:"invalid_customer"},400);
  const r=await db.prepare(`SELECT id,campaign_id,assistant_id,label,invite_attempt_id,invite_attempt_at,invite_attempt_state,invite_attempt_url,invite_attempt_bot_id,invite_attempt_chat_id
 FROM growth_analytics_links WHERE customer_id=? AND invite_attempt_state IN ('creating','uncertain','unpublished') ORDER BY invite_attempt_at DESC LIMIT 50`).bind(customerId).all<any>();
  return json({attempts:r.results??[]});
 }
 if(request.method!=="POST")return json({error:"method_not_allowed"},405);
 const b=await request.json<any>().catch(()=>null);
 if(typeof b?.customerId!=="string"||!b.customerId||b.customerId.length>160||typeof b.linkId!=="string"||!/^[a-f0-9]{32}$/.test(b.linkId)||typeof b.attemptId!=="string"||!/^[a-f0-9]{32}$/.test(b.attemptId)||b.confirmed!==true||typeof b.reason!=="string"||!b.reason.trim()||b.reason.length>500)return json({error:"invalid_invite_reconciliation"},400);
 const result=await db.batch([
  db.prepare(`UPDATE growth_analytics_links SET invite_attempt_state=iif(invite_attempt_url IS NOT NULL AND source_invite_url=invite_attempt_url,'complete','resolved')
 WHERE customer_id=? AND id=? AND invite_attempt_id=? AND invite_attempt_state IN ('creating','uncertain','unpublished') AND invite_attempt_at<=unixepoch()-120`).bind(b.customerId,b.linkId,b.attemptId),
  db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at) SELECT ?,'operator',?,?,'growth.analytics.source_invite.reconciled','growth_analytics_link',?,?,unixepoch() WHERE changes()>0").bind(uid(),operatorId,b.customerId,b.linkId,JSON.stringify({attemptId:b.attemptId,reason:b.reason.trim()}))
 ]);
 return Number(result[0]?.meta.changes||0)?json({ok:true}):json({error:"invite_reconciliation_not_available"},409);
}

const now=()=>Math.floor(Date.now()/1000);
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"cache-control":"no-store"}});
type Session={customerId:string;userId:string;role:"owner"|"admin"|"member"};
export async function handleGrowthRetentionApi(request:Request,db:D1Database,session:Session,row:any,path:string[]):Promise<Response|null>{
 if(path[4]!=="evidence-retention"&&!(path[4]==="vip-applications"&&path.length===7&&path[6]==="evidence-hold"))return null;
 if(session.customerId!==row.customer_id||!["owner","admin"].includes(session.role))return json({error:"forbidden"},403);
 const scope=[session.customerId,String(row.assistant_id),String(row.id)];
 if(path[4]==="evidence-retention"&&path.length===5&&request.method==="GET"){
  const policy=await db.prepare("SELECT days,configured_at FROM growth_evidence_retention WHERE customer_id=? AND assistant_id=? AND campaign_id=?").bind(...scope).first();
  return json({policy:policy??null});
 }
 if(session.role!=="owner")return json({error:"owner_required"},403);
 if(request.method!=="PATCH")return json({error:"method_not_allowed"},405);
 const body=await request.json<any>().catch(()=>null),at=now();
 if(body?.confirmed!==true)return json({error:"growth_retention_confirmation_required"},400);
 if(path[4]==="evidence-retention"&&path.length===5){
  const days=body.days;
  if(days!==null&&(!Number.isInteger(days)||days<30||days>365))return json({error:"growth_retention_days_invalid"},400);
  const existing=await db.prepare("SELECT days FROM growth_evidence_retention WHERE customer_id=? AND assistant_id=? AND campaign_id=?").bind(...scope).first<any>();
  if((existing?.days??null)===days)return json({ok:true});
  await db.batch([
   days===null?db.prepare("DELETE FROM growth_evidence_retention WHERE customer_id=? AND assistant_id=? AND campaign_id=?").bind(...scope):
   db.prepare("INSERT INTO growth_evidence_retention(customer_id,assistant_id,campaign_id,days,version,configured_by,configured_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(customer_id,assistant_id,campaign_id) DO UPDATE SET days=excluded.days,version=excluded.version,configured_by=excluded.configured_by,configured_at=excluded.configured_at").bind(...scope,days,crypto.randomUUID(),session.userId,at),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at) VALUES (?,'user',?,?,'growth.evidence.retention_changed','growth_campaign',?,?,?)").bind(crypto.randomUUID(),session.userId,scope[0],scope[2],JSON.stringify({days}),at)
  ]);
  return json({ok:true});
 }
 if(path[4]==="vip-applications"&&path[6]==="evidence-hold"&&path[5]&&path[5].length<=160){
  if(typeof body.hold!=="boolean")return json({error:"growth_evidence_hold_invalid"},400);
  const result=await db.batch([
   db.prepare("UPDATE growth_vip_applications SET evidence_hold=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND evidence_purge_requested_at IS NULL AND evidence_purged_at IS NULL").bind(body.hold?1:0,...scope,path[5]),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at) SELECT ?,'user',?,?,'growth.evidence.hold_changed','growth_vip_application',?,?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,scope[0],path[5],JSON.stringify({hold:body.hold}),at)
  ]);
  return Number(result[0]?.meta.changes||0)>0?json({ok:true}):json({error:"growth_evidence_hold_unavailable"},409);
 }
 return json({error:"method_not_allowed"},405);
}
/** Only run on the existing periodic cron. No active-campaign requirement for privacy cleanup. */
export async function processGrowthEvidenceRetention(db:D1Database,media:R2Bucket,at=now()){
 // Invalidate obsolete schedules after policy change/disable, bounded and without deleting evidence.
 await db.prepare(`UPDATE growth_vip_applications SET evidence_retention_due_at=NULL,evidence_retention_version=NULL
 WHERE id IN (SELECT a.id FROM growth_vip_applications a WHERE a.evidence_retention_due_at IS NOT NULL AND a.evidence_hold=0 AND a.evidence_purge_requested_at IS NULL AND a.evidence_retention_due_at<=?
 AND NOT EXISTS(SELECT 1 FROM growth_evidence_retention r WHERE r.customer_id=a.customer_id AND r.assistant_id=a.assistant_id AND r.campaign_id=a.campaign_id AND r.version=a.evidence_retention_version)
 ORDER BY a.evidence_retention_due_at,a.id LIMIT 20)`).bind(at).run();
 const due=await db.prepare(`SELECT a.id,a.customer_id,a.assistant_id,a.campaign_id,a.evidence_retention_version,r.configured_by
 FROM growth_vip_applications a JOIN growth_evidence_retention r ON r.customer_id=a.customer_id AND r.assistant_id=a.assistant_id AND r.campaign_id=a.campaign_id AND r.version=a.evidence_retention_version
 WHERE a.evidence_retention_due_at<=? AND a.evidence_hold=0 AND a.evidence_purge_requested_at IS NULL AND a.status IN ('approved','rejected') AND a.evidence_purged_at IS NULL
 ORDER BY a.evidence_retention_due_at,a.id LIMIT 10`).bind(at).all<any>();
 for(const a of due.results??[]){
  await db.batch([
   db.prepare(`UPDATE growth_vip_applications SET evidence_purge_requested_at=?,evidence_purge_actor_id=?,evidence_text=NULL,evidence_purge_retry_at=?
    WHERE id=? AND customer_id=? AND assistant_id=? AND campaign_id=? AND evidence_hold=0 AND evidence_purge_requested_at IS NULL AND evidence_purged_at IS NULL
    AND status IN ('approved','rejected') AND evidence_retention_due_at<=? AND evidence_retention_version=?
    AND EXISTS(SELECT 1 FROM growth_evidence_retention r WHERE r.customer_id=growth_vip_applications.customer_id AND r.assistant_id=growth_vip_applications.assistant_id AND r.campaign_id=growth_vip_applications.campaign_id AND r.version=growth_vip_applications.evidence_retention_version)`).bind(at,a.configured_by??null,at,a.id,a.customer_id,a.assistant_id,a.campaign_id,at,a.evidence_retention_version),
   db.prepare("INSERT INTO audit_events(id,actor_type,customer_id,action,target_type,target_id,metadata_json,created_at) SELECT ?,'system',?,'growth.evidence.purge_requested','growth_vip_application',?,?,? WHERE changes()>0").bind(crypto.randomUUID(),a.customer_id,a.id,JSON.stringify({reason:"owner_retention_policy",version:a.evidence_retention_version}),at)
  ]);
 }
 // Claim a bounded retry window; repeat deletes are safe, even when the previous outcome was ambiguous.
 const pending=await db.prepare(`SELECT id,customer_id,assistant_id,campaign_id,evidence_r2_key FROM growth_vip_applications
 WHERE evidence_purge_requested_at IS NOT NULL AND evidence_purged_at IS NULL AND evidence_purge_retry_at IS NOT NULL AND evidence_purge_retry_at<=?
 AND evidence_hold=0 AND status IN ('approved','rejected','expired','cancelled') ORDER BY evidence_purge_retry_at,id LIMIT 10`).bind(at).all<any>();
 for(const a of pending.results??[]){
  const scope=[a.id,a.customer_id,a.assistant_id,a.campaign_id];
  const claimed=await db.prepare("UPDATE growth_vip_applications SET evidence_purge_retry_at=? WHERE id=? AND customer_id=? AND assistant_id=? AND campaign_id=? AND evidence_purged_at IS NULL AND evidence_purge_retry_at<=? AND evidence_hold=0 AND status IN ('approved','rejected','expired','cancelled') RETURNING evidence_r2_key").bind(at+3600,...scope,at).first<any>();
  if(!claimed)continue;
  const expected="growth-evidence/"+a.customer_id+"/"+a.assistant_id+"/"+a.id+".jpg";
  if(claimed.evidence_r2_key&&claimed.evidence_r2_key!==expected)continue;
  try{if(claimed.evidence_r2_key)await media.delete(expected)}catch{continue}
  await db.batch([
   db.prepare("UPDATE growth_vip_applications SET evidence_text=NULL,evidence_r2_key=NULL,evidence_purged_at=?,evidence_purge_retry_at=NULL WHERE id=? AND customer_id=? AND assistant_id=? AND campaign_id=? AND evidence_purge_requested_at IS NOT NULL AND evidence_purged_at IS NULL AND status IN ('approved','rejected','expired','cancelled')").bind(at,...scope),
   db.prepare("INSERT INTO audit_events(id,actor_type,customer_id,action,target_type,target_id,created_at) SELECT ?,'system',?,'growth.evidence.purged','growth_vip_application',?,? WHERE changes()>0").bind(crypto.randomUUID(),a.customer_id,a.id,at)
  ]);
 }
}

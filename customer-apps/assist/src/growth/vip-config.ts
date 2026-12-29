import { handleGrowthRetentionApi } from "./retention.ts";
import { growthEnabled } from "./policy.ts";
import { VIP_MESSAGE_FIELDS, defaultVipMessages, normalizeVipMessages, vipMessageOverrides } from "./vip-messages.ts";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"cache-control":"no-store"}});
const now=()=>Math.floor(Date.now()/1000);
const validId=(x:unknown):x is string=>typeof x==="string"&&x.length>0&&x.length<=160;
export type VipMethod="partner_signup"|"retag"|"verified_purchase"|"custom";
type Session={customerId:string;userId:string;role:"owner"|"admin"|"member"};
export function approvalKind(method:VipMethod){
 return method==="partner_signup"||method==="retag"?"verify_partner_signup":method==="verified_purchase"?"verify_payment":"custom";
}
export function normalizeVipMethod(body:any){
 const name=typeof body?.name==="string"?body.name.trim():"",instructions=typeof body?.instructions==="string"?body.instructions.trim():"";
 if(!["partner_signup","retag","verified_purchase","custom"].includes(body?.kind)||!name||name.length>120||!instructions||instructions.length>3000||
   typeof body.requirePhoto!=="boolean"||typeof body.requireReference!=="boolean"||!body.requirePhoto&&!body.requireReference||
   body.kind==="verified_purchase"&&body.externalPurchaseAttested!==true)throw Error("invalid_growth_vip_method");
 return {kind:body.kind as VipMethod,name,instructions,requirePhoto:body.requirePhoto?1:0,requireReference:body.requireReference?1:0};
}
/** Evidence is separate from the AI context and only visible to owner/admin. */
export async function handleGrowthVipApi(request:Request,db:D1Database,session:Session,row:any,path:string[],media?:R2Bucket):Promise<Response|null>{
 const retention=await handleGrowthRetentionApi(request,db,session,row,path);if(retention)return retention;
 if(!["vip-methods","vip-applications"].includes(path[4]))return null;
 if(!["owner","admin"].includes(session.role)||session.customerId!==row.customer_id)return json({error:"forbidden"},403);
 const scope=[session.customerId,String(row.assistant_id),String(row.id)];
 if(path[4]==="vip-methods"&&path.length===5&&request.method==="GET"){
  const rows=await db.prepare("SELECT * FROM growth_vip_methods WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY created_at ASC LIMIT 30").bind(...scope).all();
  return json({methods:(rows.results??[]).map((method:any)=>({...method,messageDefaults:defaultVipMessages(method),messageOverrides:vipMessageOverrides(method)})),messageFields:VIP_MESSAGE_FIELDS});
 }
 // Owner/admin copy changes never change verification requirements or state,
 // and can be made even while applications are open and the campaign is active.
 if(path[4]==="vip-methods"&&path.length===7&&path[6]==="messages"&&request.method==="PATCH"){
  if(!await growthEnabled(db,scope[0],scope[1]))return json({error:"growth_not_enabled"},403);
  if(!["draft","paused","active"].includes(row.status))return json({error:"growth_campaign_not_editable"},409);
  const body=await request.json<any>().catch(()=>null);
  if(!body||!(body.expectedMessages===null||typeof body.expectedMessages==="string")||typeof body.expectedInstructions!=="string")return json({error:"growth_configuration_changed_reload"},409);
  let messages;try{messages=normalizeVipMessages(body.messages)}catch{return json({error:"invalid_growth_vip_messages"},400)}
  const result=await db.batch([
   db.prepare(`UPDATE growth_vip_methods SET customer_messages_json=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND customer_messages_json IS ? AND instructions=?
    AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.id=growth_vip_methods.campaign_id AND g.customer_id=growth_vip_methods.customer_id AND g.assistant_id=growth_vip_methods.assistant_id AND g.status IN ('draft','paused','active'))`).bind(Object.keys(messages).length?JSON.stringify(messages):null,...scope,path[5],body.expectedMessages,body.expectedInstructions),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,?,?,'growth_campaign',?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,scope[0],"growth.vip_method.messages.updated",scope[2],now())
  ]);
  return Number(result[0]?.meta.changes||0)?json({ok:true}):json({error:"growth_configuration_changed_reload"},409);
 }
 if(path[4]==="vip-methods"&&path.length===6&&["PATCH","DELETE"].includes(request.method)){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  if(!await growthEnabled(db,scope[0],scope[1]))return json({error:"growth_not_enabled"},403);
  if(!["draft","paused"].includes(row.status))return json({error:"campaign_must_be_paused"},409);
  const body=await request.json<any>().catch(()=>null);
  if(body?.confirmed!==true)return json({error:"growth_confirmation_required"},400);
  const guard=`customer_id=? AND assistant_id=? AND campaign_id=? AND id=?
   AND EXISTS(SELECT 1 FROM growth_campaigns g JOIN growth_campaign_settings s ON s.campaign_id=g.id AND s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id WHERE g.id=growth_vip_methods.campaign_id AND g.customer_id=growth_vip_methods.customer_id AND g.assistant_id=growth_vip_methods.assistant_id AND g.status IN ('draft','paused'))
   AND NOT EXISTS(SELECT 1 FROM growth_vip_applications app WHERE app.customer_id=growth_vip_methods.customer_id AND app.assistant_id=growth_vip_methods.assistant_id AND app.campaign_id=growth_vip_methods.campaign_id AND app.method_id=growth_vip_methods.id AND (app.status IN ('awaiting_evidence','capturing','evidence_ready','review') OR app.invite_status='processing' OR app.notice_status='processing'))`;
  let stmt:D1PreparedStatement;
  if(request.method==="PATCH"){
   let m;try{m=normalizeVipMethod(body)}catch{return json({error:"invalid_growth_vip_method"},400)}
   const old=body.expected;
   if(!old||typeof old.name!=="string"||typeof old.instructions!=="string")return json({error:"growth_configuration_changed_reload"},409);
   stmt=db.prepare(`UPDATE growth_vip_methods SET kind=?,name=?,instructions=?,require_photo=?,require_reference=? WHERE ${guard} AND kind=? AND name=? AND instructions=? AND require_photo=? AND require_reference=? AND (kind=? OR NOT EXISTS(SELECT 1 FROM growth_vip_applications app WHERE app.customer_id=growth_vip_methods.customer_id AND app.assistant_id=growth_vip_methods.assistant_id AND app.campaign_id=growth_vip_methods.campaign_id AND app.method_id=growth_vip_methods.id))`).bind(m.kind,m.name,m.instructions,m.requirePhoto,m.requireReference,...scope,path[5],old.kind,old.name,old.instructions,old.require_photo,old.require_reference,m.kind);
  }else{
   stmt=db.prepare(`DELETE FROM growth_vip_methods WHERE ${guard} AND NOT EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=growth_vip_methods.customer_id AND a.assistant_id=growth_vip_methods.assistant_id AND a.campaign_id=growth_vip_methods.campaign_id AND a.kind='vip' AND json_extract(a.config_json,'$.methodId')=growth_vip_methods.id) AND NOT EXISTS(SELECT 1 FROM growth_vip_applications app WHERE app.customer_id=growth_vip_methods.customer_id AND app.assistant_id=growth_vip_methods.assistant_id AND app.campaign_id=growth_vip_methods.campaign_id AND app.method_id=growth_vip_methods.id AND (app.evidence_r2_key IS NOT NULL OR app.evidence_hold=1 OR ?<>1))`).bind(...scope,path[5],body.deleteHistory===true?1:0);
  }
  const result=await db.batch([stmt,db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,?,?,'growth_campaign',?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,scope[0],"growth.vip_method."+request.method.toLowerCase(),scope[2],now())]);
  return Number(result[0]?.meta.changes||0)?json({ok:true}):json({error:"growth_item_in_use_or_changed"},409);
 }
 if(path[4]==="vip-methods"&&path.length===5&&request.method==="POST"){
  if(!await growthEnabled(db,scope[0],scope[1]))return json({error:"growth_not_enabled"},403);
  if(!["draft","paused"].includes(row.status))return json({error:"campaign_must_be_paused"},409);
  const body=await request.json<any>().catch(()=>null);let m;try{m=normalizeVipMethod(body)}catch{return json({error:"invalid_growth_vip_method"},400)}
  const id=crypto.randomUUID();
  await db.prepare("INSERT INTO growth_vip_methods(id,customer_id,assistant_id,campaign_id,kind,name,instructions,require_photo,require_reference,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(id,...scope,m.kind,m.name,m.instructions,m.requirePhoto,m.requireReference,now()).run();
  return json({id},201);
 }
 if(path[4]==="vip-applications"&&path.length===5&&request.method==="GET"){
  const rows=await db.prepare(`SELECT a.id,a.status,a.approval_id,CASE WHEN a.evidence_purge_requested_at IS NULL THEN a.evidence_text ELSE NULL END AS evidence_text,(a.evidence_r2_key IS NOT NULL AND a.evidence_purge_requested_at IS NULL) AS has_photo,a.evidence_purge_requested_at,a.evidence_purged_at,a.evidence_hold,a.evidence_retention_due_at,a.invite_status,a.created_at,a.updated_at,a.expires_at,
   ct.first_name,ct.telegram_user_id,m.name AS method_name,m.kind,v.status AS entitlement_status
   FROM growth_vip_applications a JOIN growth_contacts ct ON ct.id=a.contact_id AND ct.customer_id=a.customer_id AND ct.assistant_id=a.assistant_id AND ct.campaign_id=a.campaign_id
   JOIN growth_vip_methods m ON m.id=a.method_id AND m.customer_id=a.customer_id AND m.assistant_id=a.assistant_id AND m.campaign_id=a.campaign_id
   LEFT JOIN growth_vip_entitlements v ON v.application_id=a.id AND v.customer_id=a.customer_id AND v.assistant_id=a.assistant_id AND v.campaign_id=a.campaign_id
   WHERE a.customer_id=? AND a.assistant_id=? AND a.campaign_id=? ORDER BY a.created_at DESC LIMIT 100`).bind(...scope).all();
  return json({applications:rows.results??[]});
 }
 if(path[4]==="vip-applications"&&validId(path[5])&&path[6]==="evidence"&&path.length===7&&request.method==="DELETE"){
  if(session.role!=="owner")return json({error:"owner_required"},403);
  const body=await request.json<any>().catch(()=>null),reason=typeof body?.reason==="string"?body.reason.trim():"";
  if(body?.confirmed!==true||!reason||reason.length>240)return json({error:"growth_evidence_purge_confirmation_required"},400);
  const id=path[5],at=now(),expected="growth-evidence/"+scope[0]+"/"+scope[1]+"/"+id+".jpg";
  const load=()=>db.prepare("SELECT status,evidence_text,evidence_r2_key,evidence_purge_requested_at,evidence_purged_at,evidence_hold FROM growth_vip_applications WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?").bind(...scope,id).first<any>();
  let evidence=await load();
  if(!evidence)return json({error:"growth_evidence_not_found"},404);
  if(evidence.evidence_purged_at!=null)return json({ok:true,status:"purged"});
  // Only reviewed terminal applications; do not race capture or destroy pending review evidence.
  if(Number(evidence.evidence_hold)===1)return json({error:"growth_evidence_on_hold"},409);
  if(!["approved","rejected","expired","cancelled"].includes(evidence.status))return json({error:"growth_evidence_review_not_final"},409);
  if(evidence.evidence_r2_key&&(evidence.evidence_r2_key!==expected||!media))return json({error:"growth_evidence_storage_unavailable"},409);
  if(evidence.evidence_purge_requested_at==null){
   if(!evidence.evidence_text&&!evidence.evidence_r2_key)return json({error:"growth_evidence_not_found"},404);
   await db.batch([
    db.prepare("UPDATE growth_vip_applications SET evidence_purge_requested_at=?,evidence_purge_actor_id=?,evidence_text=NULL,evidence_purge_retry_at=? WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND status IN ('approved','rejected','expired','cancelled') AND evidence_purge_requested_at IS NULL AND evidence_purged_at IS NULL AND evidence_hold=0").bind(at,session.userId,at+3600,...scope,id),
    db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at) SELECT ?,'user',?,?,'growth.evidence.purge_requested','growth_vip_application',?,?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,scope[0],id,JSON.stringify({reason}),at)
   ]);
  }
  evidence=await load();
  if(!evidence||evidence.evidence_purge_requested_at==null)return json({error:"growth_evidence_state_changed"},409);
  if(evidence.evidence_purged_at!=null)return json({ok:true,status:"purged"});
  // R2 delete is idempotent. On failure retain the scoped key, hide the evidence and allow retry.
  if(evidence.evidence_r2_key){
   if(evidence.evidence_r2_key!==expected||!media)return json({error:"growth_evidence_storage_unavailable"},409);
   try{await media.delete(expected)}catch{return json({error:"growth_evidence_purge_pending",retryable:true},503)}
  }
  await db.batch([
   db.prepare("UPDATE growth_vip_applications SET evidence_text=NULL,evidence_r2_key=NULL,evidence_purged_at=?,evidence_purge_retry_at=NULL WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND evidence_purge_requested_at IS NOT NULL AND evidence_purged_at IS NULL AND status IN ('approved','rejected','expired','cancelled')").bind(now(),...scope,id),
   db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,created_at) SELECT ?,'user',?,?,'growth.evidence.purged','growth_vip_application',?,? WHERE changes()>0").bind(crypto.randomUUID(),session.userId,scope[0],id,now())
  ]);
  return json({ok:true,status:"purged"});
 }
 if(path[4]==="vip-applications"&&validId(path[5])&&path[6]==="evidence"&&path.length===7&&request.method==="GET"){
  const evidence=await db.prepare("SELECT evidence_r2_key FROM growth_vip_applications WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? AND evidence_purge_requested_at IS NULL LIMIT 1").bind(...scope,path[5]).first<any>();
  const expected="growth-evidence/"+scope[0]+"/"+scope[1]+"/"+path[5]+".jpg";
  if(!evidence?.evidence_r2_key||evidence.evidence_r2_key!==expected||!media)return json({error:"growth_evidence_not_found"},404);
  const object=await media.get(expected);
  if(!object)return json({error:"growth_evidence_not_found"},404);
  return new Response(object.body,{headers:{"content-type":"image/jpeg","cache-control":"private, no-store","x-content-type-options":"nosniff","content-security-policy":"default-src 'none'","content-disposition":"inline; filename=verification.jpg"}});
 }
 return json({error:"method_not_allowed"},405);
}

import { growthEnabled } from "./policy.ts";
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
 if(!["vip-methods","vip-applications"].includes(path[4]))return null;
 if(!["owner","admin"].includes(session.role)||session.customerId!==row.customer_id)return json({error:"forbidden"},403);
 const scope=[session.customerId,String(row.assistant_id),String(row.id)];
 if(path[4]==="vip-methods"&&path.length===5&&request.method==="GET"){
  const rows=await db.prepare("SELECT * FROM growth_vip_methods WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY created_at ASC LIMIT 30").bind(...scope).all();
  return json({methods:rows.results??[]});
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
  const rows=await db.prepare(`SELECT a.id,a.status,a.approval_id,a.evidence_text,a.evidence_r2_key IS NOT NULL AS has_photo,a.invite_status,a.created_at,a.updated_at,a.expires_at,
   ct.first_name,ct.telegram_user_id,m.name AS method_name,m.kind,v.status AS entitlement_status
   FROM growth_vip_applications a JOIN growth_contacts ct ON ct.id=a.contact_id AND ct.customer_id=a.customer_id AND ct.assistant_id=a.assistant_id AND ct.campaign_id=a.campaign_id
   JOIN growth_vip_methods m ON m.id=a.method_id AND m.customer_id=a.customer_id AND m.assistant_id=a.assistant_id AND m.campaign_id=a.campaign_id
   LEFT JOIN growth_vip_entitlements v ON v.application_id=a.id AND v.customer_id=a.customer_id AND v.assistant_id=a.assistant_id AND v.campaign_id=a.campaign_id
   WHERE a.customer_id=? AND a.assistant_id=? AND a.campaign_id=? ORDER BY a.created_at DESC LIMIT 100`).bind(...scope).all();
  return json({applications:rows.results??[]});
 }
 if(path[4]==="vip-applications"&&validId(path[5])&&path[6]==="evidence"&&path.length===7&&request.method==="GET"){
  const evidence=await db.prepare("SELECT evidence_r2_key FROM growth_vip_applications WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=? LIMIT 1").bind(...scope,path[5]).first<any>();
  const expected="growth-evidence/"+scope[0]+"/"+scope[1]+"/"+path[5]+".jpg";
  if(!evidence?.evidence_r2_key||evidence.evidence_r2_key!==expected||!media)return json({error:"growth_evidence_not_found"},404);
  const object=await media.get(expected);
  if(!object)return json({error:"growth_evidence_not_found"},404);
  return new Response(object.body,{headers:{"content-type":"image/jpeg","cache-control":"private, no-store","x-content-type-options":"nosniff","content-security-policy":"default-src 'none'","content-disposition":"inline; filename=verification.jpg"}});
 }
 return json({error:"method_not_allowed"},405);
}

import { growthEnabled } from "./policy.ts";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"cache-control":"no-store"}});
type Session={customerId:string;userId:string;role:"owner"|"admin"|"member"};
const validId=(x:unknown):x is string=>typeof x==="string"&&x.length>0&&x.length<=160;
export const GROWTH_CONTACT_PAGE=50;
export const GROWTH_BACKFILL_PAGE=50;
/** Cursor is an opaque last contact ID, scoped by the authenticated campaign. */
export async function handleGrowthAudienceApi(request:Request,db:D1Database,session:Session,row:any,path:string[]):Promise<Response|null>{
 const action=path[4];
 if(!["contacts","audience-summary","enroll-existing"].includes(action)||path.length!==5)return null;
 if(session.customerId!==row.customer_id||!["owner","admin"].includes(session.role))return json({error:"forbidden"},403);
 const scope=[session.customerId,String(row.assistant_id),String(row.id)];
 if(action==="contacts"){
  if(request.method!=="GET")return json({error:"method_not_allowed"},405);
  const cursor=new URL(request.url).searchParams.get("after")??"";
  if(cursor.length>160)return json({error:"invalid_growth_cursor"},400);
  const rows=await db.prepare(`SELECT ct.id,ct.telegram_user_id,ct.first_name,ct.general_membership,ct.vip_membership,ct.vip_membership_at,ct.reachability,ct.consent_state,ct.consent_source,ct.consent_at,ct.last_private_inbound_at,
   CASE WHEN ct.private_chat_id IS NOT NULL THEN 1 ELSE 0 END AS has_private_access,
   CASE WHEN EXISTS(SELECT 1 FROM growth_vip_entitlements v WHERE v.customer_id=ct.customer_id AND v.assistant_id=ct.assistant_id AND v.campaign_id=ct.campaign_id AND v.contact_id=ct.id AND v.status='granted') THEN 'granted'
   WHEN EXISTS(SELECT 1 FROM growth_vip_entitlements v WHERE v.customer_id=ct.customer_id AND v.assistant_id=ct.assistant_id AND v.campaign_id=ct.campaign_id AND v.contact_id=ct.id AND v.status='pending') OR EXISTS(SELECT 1 FROM growth_vip_applications a WHERE a.customer_id=ct.customer_id AND a.assistant_id=ct.assistant_id AND a.campaign_id=ct.campaign_id AND a.contact_id=ct.id AND a.status IN ('awaiting_evidence','capturing','evidence_ready','review')) THEN 'pending' ELSE 'none' END AS verification
   FROM growth_contacts ct WHERE ct.customer_id=? AND ct.assistant_id=? AND ct.campaign_id=? AND ct.id>? ORDER BY ct.id LIMIT ?`).bind(...scope,cursor,GROWTH_CONTACT_PAGE+1).all<any>();
  const page=(rows.results??[]).slice(0,GROWTH_CONTACT_PAGE);
  return json({contacts:page,nextCursor:(rows.results?.length??0)>GROWTH_CONTACT_PAGE?page[page.length-1].id:null});
 }
 if(action==="audience-summary"){
  if(request.method!=="GET")return json({error:"method_not_allowed"},405);
  // Deliberately capped, on demand only. Never run an audience scan in the cron or inbound path.
  const counts=await db.prepare(`SELECT COUNT(*) AS captured,
   COALESCE(SUM(general_membership='joined'),0) AS general_joined,
   COALESCE(SUM(reachability='eligible'),0) AS reachable,
   COALESCE(SUM(reachability='eligible' AND (consent_state='granted' OR (consent_state='unknown' AND EXISTS(SELECT 1 FROM growth_campaign_settings s WHERE s.customer_id=? AND s.assistant_id=? AND s.campaign_id=? AND s.external_consent_enabled=1 AND s.consent_attested_at IS NOT NULL))) AND private_chat_id IS NOT NULL),0) AS messaging_candidates,
   COALESCE(SUM(vip_membership='joined'),0) AS vip_joined,
   COALESCE(SUM(vip_membership='unknown'),0) AS vip_unknown,
   COALESCE(SUM(vip_membership IN ('left','not_member','requested')),0) AS non_vip,
   COALESCE(SUM(reachability='eligible' AND private_chat_id IS NOT NULL AND consent_state='unknown' AND NOT EXISTS(SELECT 1 FROM growth_campaign_settings s WHERE s.customer_id=? AND s.assistant_id=? AND s.campaign_id=? AND s.external_consent_enabled=1 AND s.consent_attested_at IS NOT NULL)),0) AS website_qualification_unrecorded,
   COALESCE(SUM(reachability='blocked'),0) AS blocked,
   COALESCE(SUM(consent_state='withdrawn'),0) AS withdrawn
   FROM (SELECT general_membership,reachability,consent_state,private_chat_id,vip_membership FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? ORDER BY id LIMIT 10001)`).bind(...scope,...scope,...scope).first<any>();
  return json({counts,partial:Number(counts?.captured??0)>=10001,cap:10001});
 }
 if(request.method!=="POST")return json({error:"method_not_allowed"},405);
 if(session.role!=="owner")return json({error:"owner_required"},403);
 if(row.status!=="active"||!await growthEnabled(db,scope[0],scope[1]))return json({error:"growth_not_enabled"},403);
 const body=await request.json<any>().catch(()=>null),key=body?.sequenceKey,version=body?.version,cursor=body?.after??"";
 if(body?.confirmed!==true||typeof key!=="string"||!/^[A-Za-z0-9_-]{1,48}$/.test(key)||!Number.isSafeInteger(version)||version<1||typeof cursor!=="string"||cursor.length>160)return json({error:"invalid_growth_backfill"},400);
 if(!await db.prepare("SELECT id FROM growth_sequences WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND sequence_key=? AND version=?").bind(...scope,key,version).first())return json({error:"growth_sequence_not_found"},404);
 // Scan a fixed page of known contacts, not all Telegram members. Existing enrollment uniqueness makes retries safe.
 const rows=await db.prepare("SELECT id FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id>? ORDER BY id LIMIT ?").bind(...scope,cursor,GROWTH_BACKFILL_PAGE+1).all<{id:string}>();
 const page=(rows.results??[]).slice(0,GROWTH_BACKFILL_PAGE),last=page.at(-1)?.id??cursor;
 if(!page.length)return json({scanned:0,enrolled:0,nextCursor:null});
 const at=Math.floor(Date.now()/1000);
 const result=await db.batch([
  db.prepare(`INSERT OR IGNORE INTO growth_enrollments(id,customer_id,assistant_id,campaign_id,contact_id,sequence_key,version,next_step,next_due_at,status)
   SELECT lower(hex(randomblob(16))),ct.customer_id,ct.assistant_id,ct.campaign_id,ct.id,st.sequence_key,st.version,0,?+st.delay_seconds,'active'
   FROM growth_contacts ct JOIN growth_steps st ON st.customer_id=ct.customer_id AND st.assistant_id=ct.assistant_id AND st.campaign_id=ct.campaign_id AND st.sequence_key=? AND st.version=? AND st.step_number=0
   JOIN growth_campaigns g ON g.id=ct.campaign_id AND g.customer_id=ct.customer_id AND g.assistant_id=ct.assistant_id AND g.status='active'
   JOIN growth_assistant_policies p ON p.customer_id=ct.customer_id AND p.assistant_id=ct.assistant_id AND p.enabled=1
   JOIN feature_policy fp ON fp.customer_id=ct.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
   JOIN growth_campaign_settings s ON s.customer_id=ct.customer_id AND s.assistant_id=ct.assistant_id AND s.campaign_id=ct.campaign_id AND s.verified_at IS NOT NULL
   JOIN assistant_channels ch ON ch.customer_id=ct.customer_id AND ch.assistant_id=ct.assistant_id AND ch.channel='telegram' AND ch.status='active' AND ch.external_id=s.verified_bot_id
   JOIN customers c ON c.id=ct.customer_id AND c.status='active' AND c.automation_paused=0
   JOIN assistants a ON a.id=ct.assistant_id AND a.customer_id=ct.customer_id AND a.status='active' AND a.automation_paused=0
   WHERE ct.customer_id=? AND ct.assistant_id=? AND ct.campaign_id=? AND ct.id IN (${page.map(()=>"?").join(",")}) AND (ct.consent_state='granted' OR (ct.consent_state='unknown' AND s.external_consent_enabled=1 AND s.consent_attested_at IS NOT NULL)) AND ct.reachability='eligible' AND ct.private_chat_id IS NOT NULL`).bind(at,key,version,...scope,...page.map(x=>x.id)),
  db.prepare("INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at) VALUES (?,'user',?,?,'growth.sequence.backfill','growth_campaign',?,?,?)").bind(crypto.randomUUID(),session.userId,scope[0],scope[2],JSON.stringify({key,version,scanned:page.length,after:cursor}),at)
 ]);
 return json({scanned:page.length,enrolled:Number(result[0]?.meta.changes??0),nextCursor:(rows.results?.length??0)>GROWTH_BACKFILL_PAGE?last:null});
}

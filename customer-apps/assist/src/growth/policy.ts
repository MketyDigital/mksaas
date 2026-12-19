/** Growth controls use the existing authenticated customer/Operator boundaries. */
type GrowthSession={customerId:string;userId:string;role:"owner"|"admin"|"member"};
const now=()=>Math.floor(Date.now()/1000);
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});

export const GROWTH_EFFECTIVE_SQL = `SELECT a.id FROM assistants a
 JOIN customers c ON c.id=a.customer_id AND c.status='active'
 JOIN feature_policy fp ON fp.customer_id=a.customer_id AND fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1
 JOIN growth_assistant_policies p ON p.customer_id=a.customer_id AND p.assistant_id=a.id AND p.enabled=1
 JOIN assistant_channels ch ON ch.customer_id=a.customer_id AND ch.assistant_id=a.id AND ch.channel='telegram' AND ch.status='active'
 WHERE a.customer_id=? AND a.id=? AND a.status='active' LIMIT 1`;

/** Call before any campaign intake, action, delivery, or entitlement fulfillment. */
export async function growthEnabled(db:D1Database,customerId:string,assistantId:string):Promise<boolean>{
 return Boolean(await db.prepare(GROWTH_EFFECTIVE_SQL).bind(customerId,assistantId).first());
}

export async function updateGrowthEntitlement(db:D1Database,operatorId:string,customerId:string,enabled:boolean,maxAssistants?:number):Promise<boolean>{
 const timestamp=now();
 const result=await db.batch([
  db.prepare("UPDATE feature_policy SET growth_campaigns_enabled=?,max_growth_assistants=COALESCE(?,max_growth_assistants),updated_at=? WHERE customer_id=?").bind(enabled?1:0,maxAssistants??null,timestamp,customerId),
  db.prepare(`INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at)
   SELECT ?, 'operator', ?, ?, 'growth.entitlement.updated','customer',?,json_object('enabled',?,'maxGrowthAssistants',max_growth_assistants),? FROM feature_policy WHERE customer_id=? AND changes()>0`)
   .bind(crypto.randomUUID(),operatorId,customerId,customerId,enabled?1:0,timestamp,customerId)
 ]);
 return Number(result[0]?.meta?.changes||0)>0;
}

export async function handleGrowthOperatorApi(request:Request,db:D1Database,operatorId:string):Promise<Response|null>{
 if(new URL(request.url).pathname!=="/api/ops/growth-entitlement")return null;
 if(request.method!=="PATCH")return json({error:"method_not_allowed"},405);
 const body=await request.json<{customerId?:unknown;enabled?:unknown;maxGrowthAssistants?:unknown}>().catch(()=>null);
 if(!body||typeof body.customerId!=="string"||!body.customerId||body.customerId.length>160||typeof body.enabled!=="boolean")
  return json({error:"invalid_growth_entitlement"},400);
 const limit=body.maxGrowthAssistants;
 if(limit!==undefined&&(typeof limit!=="number"||!Number.isSafeInteger(limit)||limit<1||limit>1000))return json({error:"invalid_growth_assistant_limit"},400);
 try{return await updateGrowthEntitlement(db,operatorId,body.customerId,body.enabled,limit as number|undefined)?json({ok:true}):json({error:"customer_not_found"},404)}
 catch(e){if(String(e).includes("growth_assistant_limit_below_usage"))return json({error:"growth_assistant_limit_below_usage"},409);throw e}
}

export async function handleGrowthPolicyApi(request:Request,db:D1Database,customerId:string,session:GrowthSession):Promise<Response|null>{
 if(new URL(request.url).pathname!=="/api/growth-policy")return null;
 if(session.customerId!==customerId||!["owner","admin"].includes(session.role))return json({error:"forbidden"},403);
 if(request.method==="GET"){
  const rows=await db.prepare(`SELECT a.id AS assistant_id,a.name,a.status,
   COALESCE(fp.growth_campaigns_enabled,0) AS entitled,COALESCE(fp.telegram_enabled,0) AS telegram_enabled,
   COALESCE(p.enabled,0) AS enabled,
   CASE WHEN ch.status='active' THEN 1 ELSE 0 END AS telegram_connected
   FROM assistants a JOIN feature_policy fp ON fp.customer_id=a.customer_id
   LEFT JOIN growth_assistant_policies p ON p.customer_id=a.customer_id AND p.assistant_id=a.id
   LEFT JOIN assistant_channels ch ON ch.customer_id=a.customer_id AND ch.assistant_id=a.id AND ch.channel='telegram'
   WHERE a.customer_id=? ORDER BY a.created_at ASC LIMIT 100`).bind(customerId).all();
  const quota=await db.prepare("SELECT growth_campaigns_enabled AS entitled,max_growth_assistants AS maximum,(SELECT COUNT(*) FROM growth_assistant_policies p WHERE p.customer_id=fp.customer_id AND p.enabled=1) AS used FROM feature_policy fp WHERE fp.customer_id=?").bind(customerId).first<any>();
  return json({policies:rows.results??[],quota:quota??{entitled:0,maximum:1,used:0}});
 }
 if(request.method!=="PATCH")return json({error:"method_not_allowed"},405);
 if(session.role!=="owner")return json({error:"owner_required"},403);
 const body=await request.json<{assistantId?:unknown;enabled?:unknown}>().catch(()=>null);
 if(!body||typeof body.assistantId!=="string"||!body.assistantId||body.assistantId.length>160||typeof body.enabled!=="boolean")
  return json({error:"invalid_growth_policy"},400);
 const assistantId=body.assistantId,enabled=body.enabled,timestamp=now();
 const assistant=await db.prepare("SELECT id FROM assistants WHERE customer_id=? AND id=? LIMIT 1").bind(customerId,assistantId).first();
 if(!assistant)return json({error:"assistant_not_found"},404);
 let result;
 try{result=await db.batch([
  db.prepare(`INSERT INTO growth_assistant_policies(assistant_id,customer_id,enabled,updated_at,updated_by_user_id)
   SELECT a.id,a.customer_id,?,?,? FROM assistants a JOIN feature_policy fp ON fp.customer_id=a.customer_id
   WHERE a.id=? AND a.customer_id=? AND (?=0 OR (fp.growth_campaigns_enabled=1 AND fp.telegram_enabled=1 AND a.status='active'
    AND EXISTS(SELECT 1 FROM assistant_channels ch WHERE ch.customer_id=a.customer_id AND ch.assistant_id=a.id AND ch.channel='telegram' AND ch.status='active')))
   ON CONFLICT(assistant_id) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at,updated_by_user_id=excluded.updated_by_user_id
   WHERE growth_assistant_policies.customer_id=excluded.customer_id`)
   .bind(enabled?1:0,timestamp,session.userId,assistantId,customerId,enabled?1:0),
  db.prepare(`INSERT INTO audit_events(id,actor_type,actor_id,customer_id,action,target_type,target_id,metadata_json,created_at)
   SELECT ?,'user',?,?,'growth.assistant.updated','assistant',?,?,? WHERE changes()>0`)
   .bind(crypto.randomUUID(),session.userId,customerId,assistantId,JSON.stringify({enabled}),timestamp)
 ])}catch(e){if(String(e).includes("growth_assistant_limit_reached"))return json({error:"growth_assistant_limit_reached"},409);throw e}
 if(!Number(result[0]?.meta?.changes||0))return json({error:"growth_not_entitled_or_telegram_not_connected"},403);
 return json({ok:true,enabled});
}

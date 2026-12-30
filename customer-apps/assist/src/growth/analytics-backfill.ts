/** Explicit Ops-only backfill: historical evidence is never charged, never merged into
 * live cohort counts and never replays a Telegram action. Bounded batches with
 * an atomic cursor; no idle cron polling or new indexes on operational tables. */
type Scope=[string,string,string];
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const now=()=>Math.floor(Date.now()/1000);
const STREAMS=[
 {table:"growth_join_requests",at:"requested_at",metric:"general_request"},
 {table:"growth_vip_join_requests",at:"requested_at",metric:"vip_request"},
 {table:"growth_start_events",at:"created_at",metric:"bot_start"},
 {table:"growth_action_events",at:"created_at",metric:"action_received"},
 {table:"growth_vip_applications",at:"created_at",metric:"vip_application"},
 {table:"growth_deliveries",at:"created_at",metric:"delivery_created"}
] as const;
const BATCH=500;
export async function readAnalyticsHistorical(db:D1Database,scope:Scope,firstDay:number,lastDay:number){
 const job=await db.prepare("SELECT from_at,until_at,status,updated_at FROM growth_analytics_backfill_jobs WHERE customer_id=? AND assistant_id=? AND campaign_id=?").bind(...scope).first<any>();
 if(!job)return null;
 const totals=await db.prepare("SELECT metric,SUM(value) AS value FROM growth_analytics_backfill_daily WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND day BETWEEN ? AND ? GROUP BY metric").bind(...scope,firstDay,lastDay).all<any>();
 return {status:job.status,fromAt:job.from_at,untilAt:job.until_at,asOf:job.updated_at,totals:totals.results??[],definition:"retained_pre_enable_operational_records_not_live_events"};
}
export async function handleAnalyticsBackfillOps(request:Request,db:D1Database,operatorId:string):Promise<Response|null>{
 const url=new URL(request.url);
 if(url.pathname!=="/api/ops/growth-analytics-backfill")return null;
 if(!["GET","POST"].includes(request.method))return json({error:"method_not_allowed"},405);
 const body=request.method==="POST"?await request.json<any>().catch(()=>null):{customerId:url.searchParams.get("customerId"),campaignId:url.searchParams.get("campaignId")};
 if(typeof body?.customerId!=="string"||!body.customerId||body.customerId.length>160||typeof body?.campaignId!=="string"||!body.campaignId||body.campaignId.length>160)return json({error:"invalid_analytics_backfill_scope"},400);
 const campaign=await db.prepare(`SELECT g.customer_id,g.assistant_id,g.id,f.growth_analytics_enabled AS enabled,f.growth_analytics_first_enabled_at AS cutoff
 FROM growth_campaigns g JOIN feature_policy f ON f.customer_id=g.customer_id
 JOIN customers c ON c.id=g.customer_id AND c.status='active'
 JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
 WHERE g.customer_id=? AND g.id=? AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1`).bind(body.customerId,body.campaignId).first<any>();
 if(!campaign)return json({error:"campaign_not_found"},404);
 const scope:Scope=[campaign.customer_id,campaign.assistant_id,campaign.id];
 const read=()=>db.prepare("SELECT * FROM growth_analytics_backfill_jobs WHERE customer_id=? AND assistant_id=? AND campaign_id=?").bind(...scope).first<any>();
 if(request.method==="GET")return json({job:await read(),streams:STREAMS.length});
 if(!Number(campaign.enabled)||!Number(campaign.cutoff))return json({error:"analytics_backfill_requires_entitlement"},409);
 const at=now();
 // Historical window is at most 90 days preceding the first entitlement and
 // no earlier than the retained 366-day report horizon.
 const until=Number(campaign.cutoff),from=Math.max(until-90*86400,at-366*86400);
 if(from>=until)return json({error:"analytics_backfill_window_expired"},409);
 await db.prepare("INSERT OR IGNORE INTO growth_analytics_backfill_jobs(customer_id,assistant_id,campaign_id,from_at,until_at,operator_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)").bind(...scope,from,until,operatorId,at,at).run();
 const job=await read();if(!job)return json({error:"analytics_backfill_unavailable"},409);
 if(job.status==="complete")return json({job,streams:STREAMS.length});
 const index=Number(job.stream_index),stream=STREAMS[index];
 if(!stream)return json({error:"analytics_backfill_invalid_cursor"},409);
 // A range of at most 500 operational rowids. It may contain other tenants;
 // only the scoped records are counted and no unrelated row is returned.
 // Avoid repeated full scoped sorts or adding an index to each operational table.
 const high=await db.prepare("SELECT COALESCE(MAX(rowid),0) AS high FROM "+stream.table).bind().first<any>();
 const start=Number(job.cursor_rowid),end=Math.min(start+BATCH,Number(high?.high||0));
 const next=index+1,complete=end>=Number(high?.high||0);
 const cte=`WITH eligible AS (
 SELECT CAST(s.${stream.at}/86400 AS INTEGER) AS day,COUNT(*) AS value
 FROM ${stream.table} s
 JOIN growth_analytics_backfill_jobs j ON j.customer_id=s.customer_id AND j.assistant_id=s.assistant_id AND j.campaign_id=s.campaign_id
 JOIN feature_policy f ON f.customer_id=j.customer_id AND f.growth_analytics_enabled=1
 WHERE s.rowid>? AND s.rowid<=? AND j.customer_id=? AND j.assistant_id=? AND j.campaign_id=?
 AND j.status='pending' AND j.stream_index=? AND j.cursor_rowid=? AND s.${stream.at}>=j.from_at AND s.${stream.at}<j.until_at
 GROUP BY CAST(s.${stream.at}/86400 AS INTEGER)
 ) INSERT INTO growth_analytics_backfill_daily(customer_id,assistant_id,campaign_id,day,metric,value)
 SELECT ?,?,?,day,?,value FROM eligible WHERE 1
 ON CONFLICT(customer_id,assistant_id,campaign_id,day,metric) DO UPDATE SET value=value+excluded.value`;
 await db.batch([
  db.prepare(cte).bind(start,end,...scope,index,start,...scope,stream.metric),
  db.prepare(`UPDATE growth_analytics_backfill_jobs SET stream_index=?,cursor_rowid=?,status=?,updated_at=?
 WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND status='pending' AND stream_index=? AND cursor_rowid=?
 AND EXISTS(SELECT 1 FROM feature_policy f WHERE f.customer_id=growth_analytics_backfill_jobs.customer_id AND f.growth_analytics_enabled=1)`).bind(complete?next:index,complete?0:end,complete&&next===STREAMS.length?"complete":"pending",at,...scope,index,start)
 ]);
 return json({job:await read(),streams:STREAMS.length});
}
export async function purgeAnalyticsBackfill(db:D1Database,at:number){
 await db.prepare("DELETE FROM growth_analytics_backfill_daily WHERE (customer_id,assistant_id,campaign_id,day,metric) IN (SELECT customer_id,assistant_id,campaign_id,day,metric FROM growth_analytics_backfill_daily WHERE day<? ORDER BY day LIMIT 2000)").bind(Math.floor(at/86400)-366).run();
}

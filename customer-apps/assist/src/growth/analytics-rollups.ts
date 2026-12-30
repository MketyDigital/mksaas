const now=()=>Math.floor(Date.now()/1000);
const BATCH=5000;
const MAX_BATCHES=4;
type Stream="visits"|"observations";
const table=(stream:Stream)=>stream==="visits"?"growth_analytics_visits":"growth_analytics_observations";
/** Cursor and aggregate advance in the same serialized D1 batch. A retry cannot add a batch twice. */
export async function rollupAnalyticsStream(db:D1Database,stream:Stream,at=now(),limit=BATCH):Promise<boolean>{
 if(!["visits","observations"].includes(stream)||!Number.isSafeInteger(limit)||limit<1||limit>BATCH)throw Error("invalid_analytics_rollup");
 const source=table(stream),batch=`SELECT * FROM ${source} WHERE id>(SELECT last_id FROM growth_analytics_rollup_cursors WHERE stream=?) ORDER BY id LIMIT ?`;
 const projection=stream==="visits"
  ?"SELECT l.customer_id,l.assistant_id,l.campaign_id,CAST(b.occurred_at/86400 AS INTEGER),'raw_visits',COUNT(*) FROM b JOIN growth_analytics_links l ON l.id=b.link_id GROUP BY l.customer_id,l.assistant_id,l.campaign_id,CAST(b.occurred_at/86400 AS INTEGER)"
  :"SELECT customer_id,assistant_id,campaign_id,CAST(occurred_at/86400 AS INTEGER),kind,COUNT(*) FROM b GROUP BY customer_id,assistant_id,campaign_id,CAST(occurred_at/86400 AS INTEGER),kind";
 const results=await db.batch([
  db.prepare(`WITH b AS (${batch}) INSERT INTO growth_analytics_daily(customer_id,assistant_id,campaign_id,day,metric,value)
   ${projection} ON CONFLICT(customer_id,assistant_id,campaign_id,day,metric) DO UPDATE SET value=value+excluded.value`).bind(stream,limit),
  db.prepare(`UPDATE growth_analytics_rollup_cursors SET last_id=(SELECT MAX(id) FROM (${batch})),rolled_up_at=?
   WHERE stream=? AND EXISTS(SELECT 1 FROM ${source} WHERE id>growth_analytics_rollup_cursors.last_id)`).bind(stream,limit,at,stream)
 ]);
 return Number(results[1]?.meta.changes||0)>0;
}
/** Bounded global work; one indexed probe when idle. Existing hourly cron only. */
export async function processGrowthAnalyticsRollups(db:D1Database,at=now()):Promise<void>{
 const due=await db.prepare(`SELECT
 EXISTS(SELECT 1 FROM growth_analytics_visits WHERE id>(SELECT last_id FROM growth_analytics_rollup_cursors WHERE stream='visits')) AS visits,
 EXISTS(SELECT 1 FROM growth_analytics_observations WHERE id>(SELECT last_id FROM growth_analytics_rollup_cursors WHERE stream='observations')) AS observations`).bind().first<any>();
 for(const stream of ["visits","observations"] as const){
  if(!Number(due?.[stream]))continue;
  for(let n=0;n<MAX_BATCHES;n++)if(!await rollupAnalyticsStream(db,stream,at))break;
 }
}
export async function purgeAnalyticsObservations(db:D1Database,at=now()):Promise<void>{
 await db.prepare(`DELETE FROM growth_analytics_observations WHERE id IN
 (SELECT id FROM growth_analytics_observations WHERE occurred_at<? AND id<=(SELECT last_id FROM growth_analytics_rollup_cursors WHERE stream='observations') ORDER BY occurred_at LIMIT 5000)`).bind(at-90*86400).run();
 await db.prepare(`DELETE FROM growth_analytics_daily WHERE (customer_id,assistant_id,campaign_id,day,metric) IN
 (SELECT customer_id,assistant_id,campaign_id,day,metric FROM growth_analytics_daily WHERE day<? ORDER BY day LIMIT 2000)`).bind(Math.floor(at/86400)-366).run();
}

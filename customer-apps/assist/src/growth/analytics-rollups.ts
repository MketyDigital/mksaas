import {purgeAnalyticsBackfill} from "./analytics-backfill.ts";
import {cohortProjectionStatements,purgeAnalyticsCohorts} from "./analytics-cohorts.ts";
const now=()=>Math.floor(Date.now()/1000);
const BATCH=5000;
const MAX_BATCHES=4;
/** Anonymous visits are already compact daily counters. Only membership/action observations roll up.
 * Cursor and aggregate advance in a serialized D1 batch; retries never add a batch twice. */
export async function rollupAnalyticsStream(db:D1Database,stream:"observations",at=now(),limit=BATCH):Promise<boolean>{
 if(stream!=="observations"||!Number.isSafeInteger(limit)||limit<1||limit>BATCH)throw Error("invalid_analytics_rollup");
 const batch=`SELECT * FROM growth_analytics_observations WHERE id>(SELECT last_id FROM growth_analytics_rollup_cursors WHERE stream='observations') ORDER BY id LIMIT ?`;
 const results=await db.batch([
  db.prepare(`WITH b AS (${batch}) INSERT INTO growth_analytics_daily(customer_id,assistant_id,campaign_id,day,metric,value)
   SELECT customer_id,assistant_id,campaign_id,CAST(occurred_at/86400 AS INTEGER),kind,COUNT(*) FROM b
   GROUP BY customer_id,assistant_id,campaign_id,CAST(occurred_at/86400 AS INTEGER),kind
   UNION ALL
   SELECT customer_id,assistant_id,campaign_id,CAST(occurred_at/86400 AS INTEGER),'source:'||source_link_id||':'||kind,COUNT(*) FROM b WHERE source_link_id IS NOT NULL
   GROUP BY customer_id,assistant_id,campaign_id,CAST(occurred_at/86400 AS INTEGER),source_link_id,kind
   UNION ALL
   SELECT customer_id,assistant_id,campaign_id,CAST(occurred_at/86400 AS INTEGER),'action:'||detail_key,COUNT(*) FROM b WHERE kind='action_received' AND detail_key IS NOT NULL
   GROUP BY customer_id,assistant_id,campaign_id,CAST(occurred_at/86400 AS INTEGER),detail_key
   ON CONFLICT(customer_id,assistant_id,campaign_id,day,metric) DO UPDATE SET value=value+excluded.value`).bind(limit),
  ...cohortProjectionStatements(db,limit,at),
  db.prepare(`UPDATE growth_analytics_rollup_cursors SET last_id=(SELECT MAX(id) FROM (${batch})),rolled_up_at=?
   WHERE stream='observations' AND EXISTS(SELECT 1 FROM growth_analytics_observations WHERE id>growth_analytics_rollup_cursors.last_id)`).bind(limit,at)
 ]);
 return Number(results[3]?.meta.changes||0)>0;
}
export async function processGrowthAnalyticsRollups(db:D1Database,at=now()):Promise<void>{
 const due=await db.prepare(`SELECT 1 AS due FROM growth_analytics_observations WHERE id>(SELECT last_id FROM growth_analytics_rollup_cursors WHERE stream='observations') LIMIT 1`).bind().first<any>();
 if(!due)return;
 for(let n=0;n<MAX_BATCHES;n++)if(!await rollupAnalyticsStream(db,"observations",at))break;
}
export async function purgeAnalyticsObservations(db:D1Database,at=now()):Promise<void>{
 // Match the maximum hourly rollup capacity, but stop immediately after a short batch.
 for(let n=0;n<MAX_BATCHES;n++){
  const removed=await db.prepare(`DELETE FROM growth_analytics_observations WHERE id IN
 (SELECT id FROM growth_analytics_observations WHERE occurred_at<? AND id<=(SELECT last_id FROM growth_analytics_rollup_cursors WHERE stream='observations') ORDER BY occurred_at LIMIT 5000)`).bind(at-90*86400).run();
  if(Number(removed.meta.changes||0)<BATCH)break;
 }
 await db.prepare(`DELETE FROM growth_analytics_daily WHERE (customer_id,assistant_id,campaign_id,day,metric) IN
 (SELECT customer_id,assistant_id,campaign_id,day,metric FROM growth_analytics_daily WHERE day<? ORDER BY day LIMIT 2000)`).bind(Math.floor(at/86400)-366).run();
 await purgeAnalyticsCohorts(db,at);
 await purgeAnalyticsBackfill(db,at);
}

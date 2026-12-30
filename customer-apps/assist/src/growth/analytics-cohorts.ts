/** Incremental first-observed-entry cohort projections; no full contact scans.
 * Entry is the earliest recorded acquisition timestamp, then observation id.
 * Milestones are observed on/after that timestamp, not a strict ordered funnel.
 * Late earlier events move the subject and adjust old/new aggregate contributions atomically.
 */
const stages=["general_request","general_join","bot_start","vip_application","vip_evidence","vip_approved","vip_request","vip_join"] as const;
const scope=["customer_id","assistant_id","campaign_id","telegram_user_id"];
const keys=scope.join(",");
const equality=(a:string,b:string)=>scope.map(k=>a+"."+k+"="+b+"."+k).join(" AND ");
const projection=["entry_at","entry_id","entry_kind","source_key","last_seen",...stages];
const counts=["entered",...stages];
const takeNew="(p.entry_at IS NULL OR (e.occurred_at IS NOT NULL AND (e.occurred_at<p.entry_at OR (e.occurred_at=p.entry_at AND e.id<p.entry_id))))";
const ctes=`WITH b AS (
 SELECT * FROM growth_analytics_observations WHERE id>(SELECT last_id FROM growth_analytics_rollup_cursors WHERE stream='observations') ORDER BY id LIMIT ?
), grouped AS (
 SELECT ${keys},MAX(occurred_at) AS last_seen,${stages.map(s=>"MAX(iif(kind='"+s+"',occurred_at,-1)) AS "+s).join(",")} FROM b GROUP BY ${keys}
), ranked AS (
 SELECT ${keys},occurred_at,id,kind,source_link_id,ROW_NUMBER() OVER(PARTITION BY ${keys} ORDER BY occurred_at,id) AS rn
 FROM b WHERE kind IN ('general_request','general_join','bot_start')
), entry AS (SELECT * FROM ranked WHERE rn=1), next AS (
 SELECT ${scope.map(k=>"x."+k).join(",")},iif(${takeNew},e.occurred_at,p.entry_at) AS entry_at,
 iif(${takeNew},e.id,p.entry_id) AS entry_id,iif(${takeNew},e.kind,p.entry_kind) AS entry_kind,
 COALESCE(iif(${takeNew},e.source_link_id,p.source_key),'') AS source_key,
 MAX(x.last_seen,COALESCE(p.last_seen,-1)) AS last_seen,
 ${stages.map(s=>"MAX(x."+s+",COALESCE(p."+s+",-1)) AS "+s).join(",")}
 FROM grouped x LEFT JOIN growth_analytics_subjects p ON ${equality("p","x")}
 LEFT JOIN entry e ON ${equality("e","x")}
)`;
const contribution=(alias:string,sign:number)=>`${sign} AS entered,${stages.map(s=>`${sign}*iif(${alias}.${s}>=${alias}.entry_at,1,0) AS ${s}`).join(",")}`;
/** Execute both statements inside the SAME batch as the cursor advancement. */
export function cohortProjectionStatements(db:D1Database,limit:number,at:number):D1PreparedStatement[]{
 const earliestDay=Math.floor(at/86400)-366;
 return [
  db.prepare(`${ctes}, contributions AS (
   SELECT p.customer_id,p.assistant_id,p.campaign_id,CAST(p.entry_at/86400 AS INTEGER) AS day,p.source_key,${contribution("p",-1)}
   FROM growth_analytics_subjects p JOIN grouped x ON ${equality("p","x")} WHERE p.entry_at IS NOT NULL AND CAST(p.entry_at/86400 AS INTEGER)>=?
   UNION ALL
   SELECT n.customer_id,n.assistant_id,n.campaign_id,CAST(n.entry_at/86400 AS INTEGER),n.source_key,${contribution("n",1)}
   FROM next n WHERE n.entry_at IS NOT NULL AND CAST(n.entry_at/86400 AS INTEGER)>=?
  ) INSERT INTO growth_analytics_cohort_days(customer_id,assistant_id,campaign_id,day,source_key,${counts.join(",")})
  SELECT customer_id,assistant_id,campaign_id,day,source_key,${counts.map(k=>"SUM("+k+")").join(",")} FROM contributions
  GROUP BY customer_id,assistant_id,campaign_id,day,source_key HAVING ${counts.map(k=>"SUM("+k+")<>0").join(" OR ")}
  ON CONFLICT(customer_id,assistant_id,campaign_id,day,source_key) DO UPDATE SET ${counts.map(k=>k+"="+k+"+excluded."+k).join(",")}`).bind(limit,earliestDay,earliestDay),
  db.prepare(`${ctes} INSERT INTO growth_analytics_subjects(${keys},${projection.join(",")})
   SELECT ${keys},${projection.join(",")} FROM next WHERE 1
   ON CONFLICT(${keys}) DO UPDATE SET ${projection.map(k=>k+"=excluded."+k).join(",")}
   WHERE ${projection.map(k=>"growth_analytics_subjects."+k+" IS NOT excluded."+k).join(" OR ")}`).bind(limit)
 ];
}
export async function readAnalyticsCohorts(db:D1Database,scope:[string,string,string],firstDay:number,lastDay:number){
 const result=await db.prepare(`SELECT source_key,${counts.map(k=>"SUM("+k+") AS "+k).join(",")}
 FROM growth_analytics_cohort_days WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND day BETWEEN ? AND ? GROUP BY source_key HAVING SUM(entered)>0`).bind(...scope,firstDay,lastDay).all<any>();
 const rows=result.results??[];
 const totals:Record<string,number>={};for(const key of counts)totals[key]=rows.reduce((sum,r)=>sum+Number(r[key]||0),0);
 return {definition:"first_observed_entry_milestones_on_or_after_entry",totals,sources:rows};
}
export async function purgeAnalyticsCohorts(db:D1Database,at:number){
 await db.prepare("DELETE FROM growth_analytics_subjects WHERE (customer_id,assistant_id,campaign_id,telegram_user_id) IN (SELECT customer_id,assistant_id,campaign_id,telegram_user_id FROM growth_analytics_subjects WHERE last_seen<? ORDER BY last_seen LIMIT 2000)").bind(at-366*86400).run();
 await db.prepare("DELETE FROM growth_analytics_cohort_days WHERE (customer_id,assistant_id,campaign_id,day,source_key) IN (SELECT customer_id,assistant_id,campaign_id,day,source_key FROM growth_analytics_cohort_days WHERE day<? ORDER BY day LIMIT 2000)").bind(Math.floor(at/86400)-366).run();
}

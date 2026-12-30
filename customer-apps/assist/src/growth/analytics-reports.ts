import {readAnalyticsCohorts} from "./analytics-cohorts.ts";
type Scope=[string,string,string];
// Reuse the existing customer/created_at adjustment index. Only positive usage
// adjustments, scoped to the workspace and selected UTC range; not campaign facts.
// Shared by dashboard UNION and CSV; no new meter, projection, index or event writes.
export const workspaceUncapturedSql="SELECT 'workspace_other_uncaptured' AS metric,COALESCE(SUM(events),0) AS value FROM growth_analytics_grants WHERE customer_id=? AND created_at>=? AND created_at<? AND adjustment_kind='usage'";
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const csvCell=(value:unknown)=>{
 let s=String(value??"");
 if(/^[\s]*[=+\-@\t\r]/.test(s))s="'"+s;
 return '"'+s.replaceAll('"','""')+'"';
};
export async function readAnalyticsContactTimeline(db:D1Database,scope:Scope,contactId:string,url:URL):Promise<Response>{
 const contact=await db.prepare("SELECT id,telegram_user_id,first_name,general_membership,vip_membership,reachability FROM growth_contacts WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND id=?").bind(...scope,contactId).first<any>();
 if(!contact)return json({error:"analytics_contact_not_found"},404);
 const before=url.searchParams.get("before"),match=before&&/^(\d{1,12}):(\d{1,15})$/.exec(before);
 if(before&&!match)return json({error:"invalid_analytics_cursor"},400);
 const time=match?Number(match[1]):Number.MAX_SAFE_INTEGER,id=match?Number(match[2]):Number.MAX_SAFE_INTEGER;
 const rows=await db.prepare(`SELECT o.id,o.kind,o.occurred_at,o.detail_key,l.label AS source_label
 FROM growth_analytics_observations o LEFT JOIN growth_analytics_links l ON l.id=o.source_link_id AND l.customer_id=o.customer_id AND l.assistant_id=o.assistant_id AND l.campaign_id=o.campaign_id
 WHERE o.customer_id=? AND o.assistant_id=? AND o.campaign_id=? AND o.telegram_user_id=?
 AND (o.occurred_at,o.id)<(?,?) ORDER BY o.occurred_at DESC,o.id DESC LIMIT 51`).bind(...scope,String(contact.telegram_user_id),time,id).all<any>();
 const all=rows.results??[],events=all.slice(0,50),last=events.at(-1);
 return json({contact,events,nextCursor:all.length>50&&last?last.occurred_at+":"+last.id:null,coverage:"retained_observations_only",retentionDays:90});
}
export async function exportAnalyticsSummary(db:D1Database,scope:Scope,firstDay:number,lastDay:number):Promise<Response>{
 // Bounded one campaign, at most 365 days, no raw contacts or secrets.
 const daily=await db.prepare("SELECT day,metric,value FROM growth_analytics_daily WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND day BETWEEN ? AND ? ORDER BY day,metric LIMIT 20001").bind(...scope,firstDay,lastDay).all<any>();
 if((daily.results??[]).length>20000)return json({error:'analytics_export_choose_shorter_range'},400);
 const visits=await db.prepare(`SELECT v.day,l.label,v.visits FROM growth_analytics_links l JOIN growth_analytics_link_days v ON v.link_id=l.id
 WHERE l.customer_id=? AND l.assistant_id=? AND l.campaign_id=? AND v.day BETWEEN ? AND ? ORDER BY v.day,l.id LIMIT 20001`).bind(...scope,firstDay,lastDay).all<any>();
 if((visits.results??[]).length>20000)return json({error:'analytics_export_choose_shorter_range'},400);
 const resources=await db.prepare(`SELECT d.day,l.label,d.visits FROM growth_analytics_resource_links l JOIN growth_analytics_resource_days d ON d.link_id=l.id
 WHERE l.customer_id=? AND l.assistant_id=? AND l.campaign_id=? AND d.day BETWEEN ? AND ? ORDER BY d.day,l.id LIMIT 20001`).bind(...scope,firstDay,lastDay).all<any>();
 if((resources.results??[]).length>20000)return json({error:'analytics_export_choose_shorter_range'},400);
 const historical=await db.prepare("SELECT day,metric,value FROM growth_analytics_backfill_daily WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND day BETWEEN ? AND ? ORDER BY day,metric").bind(...scope,firstDay,lastDay).all<any>();
 const cohorts=await readAnalyticsCohorts(db,scope,firstDay,lastDay);
 const uncaptured=await db.prepare(workspaceUncapturedSql).bind(scope[0],firstDay*86400,(lastDay+1)*86400).first<any>();
 const labels=await db.prepare("SELECT id,label FROM growth_analytics_links WHERE customer_id=? AND assistant_id=? AND campaign_id=?").bind(...scope).all<any>();
 const names=new Map((labels.results??[]).map(r=>[String(r.id),String(r.label)]));
 const out=[["report","utc_day_or_range","source","metric","value"]];
 const day=(n:number)=>new Date(n*86400000).toISOString().slice(0,10);
 for(const r of daily.results??[]){
  const m=/^source:([a-f0-9]{32}):(.+)$/.exec(String(r.metric));
  out.push(["observed_events",day(r.day),m?(names.get(m[1])??"Unknown link"):"All",m?m[2]:r.metric,String(r.value)]);
 }
 for(const r of visits.results??[])out.push(["observed_visits",day(r.day),String(r.label),"raw_visits",String(r.visits)]);
 for(const r of resources.results??[])out.push(["observed_resource_visits",day(r.day),String(r.label),"resource_visits",String(r.visits)]);
 for(const r of historical.results??[])out.push(["historical_operational_records",day(r.day),"Historical",r.metric,String(r.value)]);
 out.push(["workspace_events",day(firstDay)+" to "+day(lastDay),"Workspace","other_uncaptured",String(uncaptured?.value??0)]);
 for(const r of cohorts.sources)for(const [key,value] of Object.entries(r))if(key!=="source_key")out.push(["observed_entry_cohort",day(firstDay)+" to "+day(lastDay),names.get(String(r.source_key))??"Unknown",key,String(value)]);
 return new Response(out.map(r=>r.map(csvCell).join(",")).join("\r\n")+"\r\n",{headers:{"content-type":"text/csv; charset=utf-8","content-disposition":'attachment; filename="growth-analytics.csv"',"cache-control":"no-store","x-content-type-options":"nosniff"}});
}

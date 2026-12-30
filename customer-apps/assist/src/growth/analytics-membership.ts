type Scope=[string,string,string];
type Counts={general:number|null;vip:number|null};
type CountReader=(assistantId:string,botId:string,generalChatId:string,vipChatId:string)=>Promise<Counts>;
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"cache-control":"no-store"}});
const clock=()=>Math.floor(Date.now()/1000);
const valid=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
const COOLDOWN=6*3600;
export async function readMembershipSnapshot(db:D1Database,scope:Scope,row:any){
 const s=await db.prepare("SELECT general_count,general_checked_at,vip_count,vip_checked_at,last_attempt_at,status FROM growth_analytics_membership_snapshots WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND bot_id=? AND general_chat_id=? AND vip_chat_id=?").bind(...scope,String(row.verified_bot_id??""),String(row.general_chat_id??""),String(row.vip_chat_id??"")).first<any>();
 return s?{...s,nextRefreshAt:Number(s.last_attempt_at)+COOLDOWN}:null;
}
export async function refreshMembershipSnapshot(db:D1Database,scope:Scope,row:any,reader:CountReader|undefined,at=clock()):Promise<Response>{
 if(!reader||!row.verified_at||!row.verified_bot_id||!row.general_chat_id||!row.vip_chat_id||row.campaign_status==="archived")return json({error:"analytics_membership_unavailable"},409);
 const bot=String(row.verified_bot_id),general=String(row.general_chat_id),vip=String(row.vip_chat_id),token=crypto.randomUUID();
 // No automatic polling or roster scans. Only an explicit refresh with a six-hour campaign cooldown.
 // Check current quota/policy atomically before making Telegram calls.
 const claimed=await db.prepare(`INSERT INTO growth_analytics_membership_snapshots(customer_id,assistant_id,campaign_id,bot_id,general_chat_id,vip_chat_id,last_attempt_at,claim_token,status)
 SELECT g.customer_id,g.assistant_id,g.id,s.verified_bot_id,g.general_chat_id,g.vip_chat_id,?,?,'pending'
 FROM growth_campaigns g JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id AND s.verified_at IS NOT NULL
 JOIN feature_policy f ON f.customer_id=g.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1 AND f.growth_analytics_paused=0
 JOIN growth_assistant_policies p ON p.customer_id=g.customer_id AND p.assistant_id=g.assistant_id AND p.enabled=1
 JOIN customers c ON c.id=g.customer_id AND c.status='active'
 LEFT JOIN growth_analytics_months m ON m.customer_id=g.customer_id AND m.period=strftime('%Y-%m','now')
 WHERE g.customer_id=? AND g.assistant_id=? AND g.id=? AND g.status<>'archived' AND s.verified_bot_id=? AND g.general_chat_id=? AND g.vip_chat_id=?
 AND COALESCE(m.used,0)<f.growth_analytics_monthly_limit+COALESCE(m.extra,0)
 ON CONFLICT(customer_id,assistant_id,campaign_id) DO UPDATE SET
 general_count=iif(growth_analytics_membership_snapshots.bot_id=excluded.bot_id AND growth_analytics_membership_snapshots.general_chat_id=excluded.general_chat_id,general_count,NULL),
 general_checked_at=iif(growth_analytics_membership_snapshots.bot_id=excluded.bot_id AND growth_analytics_membership_snapshots.general_chat_id=excluded.general_chat_id,general_checked_at,NULL),
 vip_count=iif(growth_analytics_membership_snapshots.bot_id=excluded.bot_id AND growth_analytics_membership_snapshots.vip_chat_id=excluded.vip_chat_id,vip_count,NULL),
 vip_checked_at=iif(growth_analytics_membership_snapshots.bot_id=excluded.bot_id AND growth_analytics_membership_snapshots.vip_chat_id=excluded.vip_chat_id,vip_checked_at,NULL),
 bot_id=excluded.bot_id,general_chat_id=excluded.general_chat_id,vip_chat_id=excluded.vip_chat_id,last_attempt_at=excluded.last_attempt_at,claim_token=excluded.claim_token,status='pending'
 WHERE growth_analytics_membership_snapshots.last_attempt_at<=?`).bind(at,token,...scope,bot,general,vip,at-COOLDOWN).run();
 if(!Number(claimed.meta.changes||0))return json({error:"analytics_membership_refresh_limited_or_paused",snapshot:await readMembershipSnapshot(db,scope,row)},409);
 let counts:Counts={general:null,vip:null};
 try{counts=await reader(scope[1],bot,general,vip)}catch{}
 const gc=valid(counts.general)?counts.general:null,vc=valid(counts.vip)?counts.vip:null,done=clock();
 const status=gc!==null&&vc!==null?"complete":gc!==null||vc!==null?"partial":"failed";
 await db.prepare(`UPDATE growth_analytics_membership_snapshots SET general_count=COALESCE(?,general_count),general_checked_at=iif(? IS NULL,general_checked_at,?),
 vip_count=COALESCE(?,vip_count),vip_checked_at=iif(? IS NULL,vip_checked_at,?),status=?
 WHERE customer_id=? AND assistant_id=? AND campaign_id=? AND claim_token=?
 AND EXISTS(SELECT 1 FROM growth_campaigns g JOIN growth_campaign_settings s ON s.customer_id=g.customer_id AND s.assistant_id=g.assistant_id AND s.campaign_id=g.id
 JOIN feature_policy f ON f.customer_id=g.customer_id AND f.growth_analytics_enabled=1 AND f.growth_analytics_paused=0
 WHERE g.customer_id=growth_analytics_membership_snapshots.customer_id AND g.assistant_id=growth_analytics_membership_snapshots.assistant_id AND g.id=growth_analytics_membership_snapshots.campaign_id
 AND s.verified_bot_id=growth_analytics_membership_snapshots.bot_id AND g.general_chat_id=growth_analytics_membership_snapshots.general_chat_id AND g.vip_chat_id=growth_analytics_membership_snapshots.vip_chat_id)`)
 .bind(gc,gc,done,vc,vc,done,status,...scope,token).run();
 return json({snapshot:await readMembershipSnapshot(db,scope,row),coverage:"telegram_count_snapshot_only"});
}

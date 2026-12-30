-- Telegram aggregate counts are snapshots, never proof of an individual membership.
CREATE TABLE growth_analytics_membership_snapshots (
 customer_id TEXT NOT NULL,assistant_id TEXT NOT NULL,campaign_id TEXT NOT NULL,
 bot_id TEXT NOT NULL,general_chat_id TEXT NOT NULL,vip_chat_id TEXT NOT NULL,
 last_attempt_at INTEGER NOT NULL,claim_token TEXT NOT NULL,
 general_count INTEGER CHECK(general_count IS NULL OR general_count>=0),
 general_checked_at INTEGER,
 vip_count INTEGER CHECK(vip_count IS NULL OR vip_count>=0),
 vip_checked_at INTEGER,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','complete','partial','failed')),
 PRIMARY KEY(customer_id,assistant_id,campaign_id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
) WITHOUT ROWID;

-- Analytics observations never confer admission, consent, or operational permissions.
CREATE TABLE growth_analytics_observations (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 bot_id TEXT NOT NULL,
 telegram_update_id TEXT NOT NULL,
 telegram_user_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('general_request','general_join','general_leave','vip_request','vip_join','vip_leave','bot_start','action_received','vip_application','vip_evidence','vip_review','vip_approved','vip_rejected','vip_cancelled','vip_invite_sent','vip_invite_failed','vip_invite_unknown','delivery_sent','delivery_failed','delivery_unknown','delivery_suppressed')),
 occurred_at INTEGER NOT NULL,
 detail_key TEXT,
 source_link_id TEXT REFERENCES growth_analytics_links(id) ON DELETE SET NULL,
 UNIQUE(customer_id,assistant_id,campaign_id,bot_id,telegram_update_id,kind),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
);
CREATE INDEX growth_analytics_obs_subject ON growth_analytics_observations(customer_id,assistant_id,campaign_id,telegram_user_id,occurred_at);
CREATE INDEX growth_analytics_obs_retention ON growth_analytics_observations(occurred_at);
CREATE TABLE growth_analytics_daily (
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 day INTEGER NOT NULL,
 metric TEXT NOT NULL,
 value INTEGER NOT NULL CHECK(value>=0),
 PRIMARY KEY(customer_id,assistant_id,campaign_id,day,metric),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX growth_analytics_daily_retention ON growth_analytics_daily(day);
CREATE TABLE growth_analytics_rollup_cursors (
 stream TEXT PRIMARY KEY CHECK(stream='observations'),
 last_id INTEGER NOT NULL DEFAULT 0,
 rolled_up_at INTEGER
) WITHOUT ROWID;
INSERT INTO growth_analytics_rollup_cursors(stream) VALUES ('observations');
CREATE TRIGGER growth_analytics_contact_deleted AFTER DELETE ON growth_contacts
BEGIN
 DELETE FROM growth_analytics_observations WHERE customer_id=OLD.customer_id AND assistant_id=OLD.assistant_id AND campaign_id=OLD.campaign_id AND telegram_user_id=OLD.telegram_user_id;
END;

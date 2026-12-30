-- Historical operational evidence is kept separate from billable live analytics.
ALTER TABLE feature_policy ADD COLUMN growth_analytics_first_enabled_at INTEGER;
CREATE TRIGGER growth_analytics_first_enabled AFTER UPDATE OF growth_analytics_enabled ON feature_policy
WHEN NEW.growth_analytics_enabled=1 AND OLD.growth_analytics_first_enabled_at IS NULL
BEGIN UPDATE feature_policy SET growth_analytics_first_enabled_at=unixepoch() WHERE customer_id=NEW.customer_id; END;
CREATE TABLE growth_analytics_backfill_jobs (
 customer_id TEXT NOT NULL,assistant_id TEXT NOT NULL,campaign_id TEXT NOT NULL,
 from_at INTEGER NOT NULL,until_at INTEGER NOT NULL,created_at INTEGER NOT NULL,
 operator_id TEXT NOT NULL,updated_at INTEGER NOT NULL,
 stream_index INTEGER NOT NULL DEFAULT 0,cursor_rowid INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','complete')),
 PRIMARY KEY(customer_id,assistant_id,campaign_id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE growth_analytics_backfill_daily (
 customer_id TEXT NOT NULL,assistant_id TEXT NOT NULL,campaign_id TEXT NOT NULL,
 day INTEGER NOT NULL,metric TEXT NOT NULL,value INTEGER NOT NULL CHECK(value>=0),
 PRIMARY KEY(customer_id,assistant_id,campaign_id,day,metric),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX growth_analytics_backfill_day ON growth_analytics_backfill_daily(day);

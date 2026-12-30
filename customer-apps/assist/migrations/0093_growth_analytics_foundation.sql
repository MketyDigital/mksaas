-- Independent Operator entitlement; analytics is off for every existing customer.
ALTER TABLE feature_policy ADD COLUMN growth_analytics_enabled INTEGER NOT NULL DEFAULT 0 CHECK(growth_analytics_enabled IN (0,1));
CREATE TABLE growth_analytics_links (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 capture_enabled INTEGER NOT NULL DEFAULT 0 CHECK(capture_enabled IN (0,1)),
 is_default INTEGER NOT NULL DEFAULT 1 CHECK(is_default IN (0,1)),
 label TEXT NOT NULL DEFAULT 'Default' CHECK(length(label) BETWEEN 1 AND 60),
 source_invite_url TEXT,
 source_invite_bot_id TEXT,
 source_invite_chat_id TEXT,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
);
-- Only the default link is unique per campaign. Named links are optional and never recycled.
CREATE UNIQUE INDEX growth_analytics_default_link ON growth_analytics_links(customer_id,assistant_id,campaign_id) WHERE is_default=1;
CREATE UNIQUE INDEX growth_analytics_named_label ON growth_analytics_links(customer_id,assistant_id,campaign_id,label COLLATE NOCASE) WHERE is_default=0;
CREATE UNIQUE INDEX growth_analytics_source_invite ON growth_analytics_links(customer_id,assistant_id,campaign_id,source_invite_url) WHERE source_invite_url IS NOT NULL;
CREATE INDEX growth_analytics_link_scope ON growth_analytics_links(customer_id,assistant_id,campaign_id,is_default);
-- Aggregate anonymous visits directly; no per-click row/index churn or raw-click expiry writes.
CREATE TABLE growth_analytics_link_days (
 link_id TEXT NOT NULL REFERENCES growth_analytics_links(id) ON DELETE CASCADE,
 day INTEGER NOT NULL,
 visits INTEGER NOT NULL DEFAULT 1 CHECK(visits>0),
 PRIMARY KEY(link_id,day)
) WITHOUT ROWID;
CREATE INDEX growth_analytics_link_day_retention ON growth_analytics_link_days(day);
-- Regrant never silently re-enables optional capture. Previously shared links still forward.
CREATE TRIGGER growth_analytics_revoke AFTER UPDATE OF growth_analytics_enabled,growth_campaigns_enabled ON feature_policy
WHEN (OLD.growth_analytics_enabled=1 AND NEW.growth_analytics_enabled=0) OR (OLD.growth_campaigns_enabled=1 AND NEW.growth_campaigns_enabled=0)
BEGIN
 UPDATE growth_analytics_links SET capture_enabled=0,updated_at=unixepoch() WHERE customer_id=NEW.customer_id AND capture_enabled=1;
END;
CREATE TRIGGER growth_analytics_assistant_revoke AFTER UPDATE OF enabled ON growth_assistant_policies
WHEN OLD.enabled=1 AND NEW.enabled=0
BEGIN
 UPDATE growth_analytics_links SET capture_enabled=0,updated_at=unixepoch() WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND capture_enabled=1;
END;

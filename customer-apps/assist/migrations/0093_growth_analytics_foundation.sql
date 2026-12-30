-- Independent Operator entitlement; analytics is off for every existing customer.
ALTER TABLE feature_policy ADD COLUMN growth_analytics_enabled INTEGER NOT NULL DEFAULT 0 CHECK(growth_analytics_enabled IN (0,1));
CREATE TABLE growth_analytics_links (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 capture_enabled INTEGER NOT NULL DEFAULT 0 CHECK(capture_enabled IN (0,1)),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,campaign_id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
);
CREATE TABLE growth_analytics_visits (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 link_id TEXT NOT NULL REFERENCES growth_analytics_links(id) ON DELETE CASCADE,
 occurred_at INTEGER NOT NULL
);
CREATE INDEX growth_analytics_visits_link_time ON growth_analytics_visits(link_id,occurred_at);
CREATE INDEX growth_analytics_visits_retention ON growth_analytics_visits(occurred_at);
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

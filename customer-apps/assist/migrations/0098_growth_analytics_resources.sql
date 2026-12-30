-- Optional public resource buttons; independent of protected Telegram invites.
ALTER TABLE feature_policy ADD COLUMN growth_analytics_resource_limit INTEGER NOT NULL DEFAULT 0 CHECK(growth_analytics_resource_limit BETWEEN 0 AND 50);
CREATE TABLE growth_analytics_resource_links (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL, assistant_id TEXT NOT NULL, campaign_id TEXT NOT NULL,
 action_id TEXT NOT NULL, label TEXT NOT NULL, target_url TEXT NOT NULL,
 capture_enabled INTEGER NOT NULL DEFAULT 0 CHECK(capture_enabled IN (0,1)),
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,campaign_id,action_id,target_url),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
);
CREATE TABLE growth_analytics_resource_days (
 link_id TEXT NOT NULL REFERENCES growth_analytics_resource_links(id) ON DELETE CASCADE,
 day INTEGER NOT NULL, visits INTEGER NOT NULL CHECK(visits>0),
 PRIMARY KEY(link_id,day)
) WITHOUT ROWID;
CREATE INDEX growth_analytics_resource_retention ON growth_analytics_resource_days(day);

CREATE TRIGGER growth_analytics_resource_day_insert BEFORE INSERT ON growth_analytics_resource_days
WHEN NEW.visits<>1 OR NOT EXISTS(
 SELECT 1 FROM growth_analytics_resource_links l JOIN feature_policy f ON f.customer_id=l.customer_id
 JOIN customers c ON c.id=f.customer_id AND c.status='active'
 JOIN growth_assistant_policies p ON p.customer_id=l.customer_id AND p.assistant_id=l.assistant_id AND p.enabled=1
 JOIN growth_campaigns g ON g.customer_id=l.customer_id AND g.assistant_id=l.assistant_id AND g.id=l.campaign_id AND g.status<>'archived'
 LEFT JOIN growth_analytics_months m ON m.customer_id=f.customer_id AND m.period=strftime('%Y-%m','now')
 WHERE l.id=NEW.link_id AND l.capture_enabled=1 AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1
 AND f.telegram_enabled=1 AND f.growth_analytics_paused=0 AND f.growth_analytics_resource_limit>0
 AND COALESCE(m.used,0)<f.growth_analytics_monthly_limit+COALESCE(m.extra,0)
)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER growth_analytics_resource_day_update BEFORE UPDATE ON growth_analytics_resource_days
WHEN NEW.link_id<>OLD.link_id OR NEW.day<>OLD.day OR NEW.visits<>OLD.visits+1 OR NOT EXISTS(
 SELECT 1 FROM growth_analytics_resource_links l JOIN feature_policy f ON f.customer_id=l.customer_id
 JOIN customers c ON c.id=f.customer_id AND c.status='active'
 JOIN growth_assistant_policies p ON p.customer_id=l.customer_id AND p.assistant_id=l.assistant_id AND p.enabled=1
 JOIN growth_campaigns g ON g.customer_id=l.customer_id AND g.assistant_id=l.assistant_id AND g.id=l.campaign_id AND g.status<>'archived'
 LEFT JOIN growth_analytics_months m ON m.customer_id=f.customer_id AND m.period=strftime('%Y-%m','now')
 WHERE l.id=NEW.link_id AND l.capture_enabled=1 AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1
 AND f.telegram_enabled=1 AND f.growth_analytics_paused=0 AND f.growth_analytics_resource_limit>0
 AND COALESCE(m.used,0)<f.growth_analytics_monthly_limit+COALESCE(m.extra,0)
)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER growth_analytics_resource_meter_insert AFTER INSERT ON growth_analytics_resource_days
BEGIN INSERT INTO growth_analytics_months(customer_id,period,used)
 SELECT customer_id,strftime('%Y-%m','now'),1 FROM growth_analytics_resource_links WHERE id=NEW.link_id
 ON CONFLICT(customer_id,period) DO UPDATE SET used=used+1; END;
CREATE TRIGGER growth_analytics_resource_meter_update AFTER UPDATE OF visits ON growth_analytics_resource_days
BEGIN INSERT INTO growth_analytics_months(customer_id,period,used)
 SELECT customer_id,strftime('%Y-%m','now'),1 FROM growth_analytics_resource_links WHERE id=NEW.link_id
 ON CONFLICT(customer_id,period) DO UPDATE SET used=used+1; END;
CREATE TRIGGER growth_analytics_resource_revoke AFTER UPDATE OF growth_analytics_enabled,growth_campaigns_enabled,growth_analytics_resource_limit ON feature_policy
WHEN (OLD.growth_analytics_enabled=1 AND NEW.growth_analytics_enabled=0)
 OR (OLD.growth_campaigns_enabled=1 AND NEW.growth_campaigns_enabled=0)
 OR (OLD.growth_analytics_resource_limit>0 AND NEW.growth_analytics_resource_limit=0)
BEGIN
 UPDATE growth_analytics_resource_links SET capture_enabled=0,updated_at=unixepoch() WHERE customer_id=NEW.customer_id AND capture_enabled=1;
 UPDATE growth_actions SET config_json=json_remove(config_json,'$.analyticsTrackedResource') WHERE customer_id=NEW.customer_id AND json_valid(config_json) AND json_type(config_json,'$.analyticsTrackedResource')='object';
END;
CREATE TRIGGER growth_analytics_resource_assistant_revoke AFTER UPDATE OF enabled ON growth_assistant_policies
WHEN OLD.enabled=1 AND NEW.enabled=0
BEGIN
 UPDATE growth_analytics_resource_links SET capture_enabled=0,updated_at=unixepoch() WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND capture_enabled=1;
 UPDATE growth_actions SET config_json=json_remove(config_json,'$.analyticsTrackedResource') WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND json_valid(config_json) AND json_type(config_json,'$.analyticsTrackedResource')='object';
END;
CREATE TRIGGER growth_analytics_resource_action_deleted AFTER DELETE ON growth_actions
BEGIN
 UPDATE growth_analytics_resource_links SET capture_enabled=0,updated_at=unixepoch() WHERE customer_id=OLD.customer_id AND assistant_id=OLD.assistant_id AND campaign_id=OLD.campaign_id AND action_id=OLD.id AND capture_enabled=1;
END;

-- Owner activation audit and fail-closed policy revocation.
ALTER TABLE growth_campaign_settings ADD COLUMN activated_at INTEGER;
ALTER TABLE growth_campaign_settings ADD COLUMN activated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE growth_campaign_settings ADD COLUMN protected_links_attested_at INTEGER;
CREATE TRIGGER IF NOT EXISTS growth_pause_on_entitlement_revocation AFTER UPDATE OF growth_campaigns_enabled,telegram_enabled ON feature_policy
WHEN NEW.growth_campaigns_enabled=0 OR NEW.telegram_enabled=0
BEGIN
 UPDATE growth_campaigns SET status='paused',updated_at=unixepoch() WHERE customer_id=NEW.customer_id AND status='active';
END;
CREATE TRIGGER IF NOT EXISTS growth_pause_on_policy_revocation AFTER UPDATE OF enabled ON growth_assistant_policies
WHEN NEW.enabled=0
BEGIN
 UPDATE growth_campaigns SET status='paused',updated_at=unixepoch() WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND status='active';
END;

CREATE INDEX IF NOT EXISTS idx_growth_active_campaign_gate ON growth_campaigns(status,id) WHERE status='active';

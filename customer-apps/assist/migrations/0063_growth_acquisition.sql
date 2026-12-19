-- Additional state for bounded welcome and approval recovery.
ALTER TABLE growth_join_requests ADD COLUMN welcome_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE growth_join_requests ADD COLUMN approval_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE growth_contacts ADD COLUMN general_membership_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE growth_contacts ADD COLUMN vip_membership_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE growth_contacts ADD COLUMN reachability_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE growth_contacts ADD COLUMN general_event_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE growth_contacts ADD COLUMN vip_event_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE growth_contacts ADD COLUMN reachability_event_id INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_growth_contacts_telegram ON growth_contacts(customer_id,assistant_id,telegram_user_id,campaign_id);
CREATE INDEX IF NOT EXISTS idx_growth_join_due ON growth_join_requests(retry_at,id) WHERE retry_at IS NOT NULL AND approval_status IN ('pending','processing','unknown');

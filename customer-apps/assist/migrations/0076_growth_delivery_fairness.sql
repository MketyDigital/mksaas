-- Bounded, rotating selection of due campaigns.
CREATE INDEX IF NOT EXISTS idx_growth_delivery_campaign_due ON growth_deliveries(customer_id,assistant_id,campaign_id,due_at,id) WHERE status='scheduled';
CREATE TABLE IF NOT EXISTS growth_scheduler_cursor (
 name TEXT PRIMARY KEY,
 last_campaign_id TEXT NOT NULL DEFAULT ''
);

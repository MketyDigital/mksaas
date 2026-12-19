-- Durable deterministic action claims. No action sends are retried on ambiguous outcomes.
CREATE TABLE IF NOT EXISTS growth_action_events (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 contact_id TEXT NOT NULL,
 action_id TEXT NOT NULL,
 telegram_update_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'processing' CHECK(status IN ('processing','sent','failed','unknown','redirected','handled')),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,telegram_update_id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id,contact_id) REFERENCES growth_contacts(customer_id,assistant_id,campaign_id,id) ON DELETE CASCADE,
 FOREIGN KEY(customer_id,assistant_id,campaign_id,action_id) REFERENCES growth_actions(customer_id,assistant_id,campaign_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_growth_action_history ON growth_action_events(customer_id,assistant_id,campaign_id,created_at);

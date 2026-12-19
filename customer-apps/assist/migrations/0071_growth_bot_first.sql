-- Campaign start events: permanent chat access only after genuine private inbound.
CREATE TABLE IF NOT EXISTS growth_start_events (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL REFERENCES growth_campaigns(id) ON DELETE CASCADE,
 contact_id TEXT NOT NULL REFERENCES growth_contacts(id) ON DELETE CASCADE,
 telegram_update_id TEXT NOT NULL,
 welcome_status TEXT NOT NULL DEFAULT 'processing' CHECK(welcome_status IN ('processing','sent','failed','unknown')),
 invite_status TEXT NOT NULL DEFAULT 'pending' CHECK(invite_status IN ('pending','processing','sent','failed','unknown','not_needed')),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,telegram_update_id)
);
CREATE INDEX IF NOT EXISTS growth_start_contact_idx ON growth_start_events(customer_id,assistant_id,campaign_id,contact_id,welcome_status);

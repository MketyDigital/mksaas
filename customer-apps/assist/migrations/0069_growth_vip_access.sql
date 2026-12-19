-- Protected invitation and independently recoverable VIP admission.
ALTER TABLE growth_campaign_settings ADD COLUMN vip_link_bot_id TEXT;
ALTER TABLE growth_campaign_settings ADD COLUMN general_link_bot_id TEXT;
ALTER TABLE growth_campaign_settings ADD COLUMN vip_link_verified_at INTEGER;
ALTER TABLE growth_campaign_settings ADD COLUMN general_link_verified_at INTEGER;
CREATE TABLE IF NOT EXISTS growth_vip_join_requests (
 id TEXT PRIMARY KEY,customer_id TEXT NOT NULL,assistant_id TEXT NOT NULL,campaign_id TEXT NOT NULL,contact_id TEXT NOT NULL,
 telegram_update_id TEXT NOT NULL,chat_id TEXT NOT NULL,requested_at INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','approved','failed','unknown','denied')),
 attempts INTEGER NOT NULL DEFAULT 0,claimed_at INTEGER,retry_at INTEGER,last_error TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,telegram_update_id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id,contact_id) REFERENCES growth_contacts(customer_id,assistant_id,campaign_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_growth_vip_join_due ON growth_vip_join_requests(retry_at,id) WHERE status IN ('pending','processing','unknown') AND retry_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_growth_vip_join_contact ON growth_vip_join_requests(customer_id,assistant_id,campaign_id,contact_id,status,requested_at);
CREATE TRIGGER IF NOT EXISTS growth_vip_grant_join_due AFTER UPDATE OF status ON growth_vip_entitlements
WHEN OLD.status='pending' AND NEW.status='granted'
BEGIN
 UPDATE growth_vip_join_requests SET retry_at=NEW.updated_at,updated_at=NEW.updated_at
 WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND campaign_id=NEW.campaign_id AND contact_id=NEW.contact_id AND status='pending' AND retry_at IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS growth_vip_link_transport_changed AFTER UPDATE OF external_id,status ON assistant_channels
WHEN NEW.channel='telegram' AND (OLD.external_id IS NOT NEW.external_id OR (OLD.status='active' AND NEW.status<>'active'))
BEGIN
 UPDATE growth_campaign_settings SET vip_link_verified_at=NULL,general_link_verified_at=NULL
 WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id;
 UPDATE growth_vip_join_requests SET status='unknown',retry_at=NULL,claimed_at=NULL,last_error='telegram_transport_changed',updated_at=unixepoch()
 WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND status IN ('pending','processing','unknown');
END;

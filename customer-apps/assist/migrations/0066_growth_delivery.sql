-- Lazy scheduling; no new Cloudflare resources.
CREATE TABLE IF NOT EXISTS growth_sequences (
 id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, assistant_id TEXT NOT NULL, campaign_id TEXT NOT NULL,
 sequence_key TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), name TEXT NOT NULL, created_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,campaign_id,sequence_key,version),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
);
ALTER TABLE growth_campaign_settings ADD COLUMN auto_sequence_key TEXT;
ALTER TABLE growth_campaign_settings ADD COLUMN auto_sequence_version INTEGER;
ALTER TABLE growth_deliveries ADD COLUMN audience TEXT NOT NULL DEFAULT 'all' CHECK(audience IN ('all','non_vip','vip'));
ALTER TABLE growth_deliveries ADD COLUMN enrollment_id TEXT REFERENCES growth_enrollments(id) ON DELETE CASCADE;
ALTER TABLE growth_deliveries ADD COLUMN step_number INTEGER;
ALTER TABLE growth_deliveries ADD COLUMN broadcast_id TEXT REFERENCES growth_broadcasts(id) ON DELETE CASCADE;
ALTER TABLE growth_broadcasts ADD COLUMN expanded_at INTEGER;
ALTER TABLE growth_broadcasts ADD COLUMN audience_cutoff_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_growth_delivery_enrollment ON growth_deliveries(enrollment_id,step_number) WHERE enrollment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_growth_delivery_broadcast ON growth_deliveries(broadcast_id,status) WHERE broadcast_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_growth_delivery_stale ON growth_deliveries(claimed_at,id) WHERE status='processing';
CREATE TABLE IF NOT EXISTS growth_bot_send_budget (
 bot_id TEXT PRIMARY KEY, window_start INTEGER NOT NULL, sends INTEGER NOT NULL DEFAULT 0, blocked_until INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER IF NOT EXISTS growth_auto_enroll_insert AFTER INSERT ON growth_contacts
WHEN NEW.reachability='eligible' AND NEW.consent_state='granted'
BEGIN
 INSERT OR IGNORE INTO growth_enrollments(id,customer_id,assistant_id,campaign_id,contact_id,sequence_key,version,next_step,next_due_at,status)
 SELECT lower(hex(randomblob(16))),NEW.customer_id,NEW.assistant_id,NEW.campaign_id,NEW.id,s.auto_sequence_key,s.auto_sequence_version,0,unixepoch()+st.delay_seconds,'active'
 FROM growth_campaign_settings s JOIN growth_campaigns g ON g.id=s.campaign_id AND g.customer_id=s.customer_id AND g.assistant_id=s.assistant_id AND g.status='active'
 JOIN growth_steps st ON st.customer_id=s.customer_id AND st.assistant_id=s.assistant_id AND st.campaign_id=s.campaign_id AND st.sequence_key=s.auto_sequence_key AND st.version=s.auto_sequence_version AND st.step_number=0
 WHERE s.campaign_id=NEW.campaign_id AND s.customer_id=NEW.customer_id AND s.assistant_id=NEW.assistant_id;
END;
CREATE TRIGGER IF NOT EXISTS growth_auto_enroll_update AFTER UPDATE OF reachability,consent_state ON growth_contacts
WHEN NEW.reachability='eligible' AND NEW.consent_state='granted' AND (OLD.reachability<>'eligible' OR OLD.consent_state<>'granted')
BEGIN
 INSERT OR IGNORE INTO growth_enrollments(id,customer_id,assistant_id,campaign_id,contact_id,sequence_key,version,next_step,next_due_at,status)
 SELECT lower(hex(randomblob(16))),NEW.customer_id,NEW.assistant_id,NEW.campaign_id,NEW.id,s.auto_sequence_key,s.auto_sequence_version,0,unixepoch()+st.delay_seconds,'active'
 FROM growth_campaign_settings s JOIN growth_campaigns g ON g.id=s.campaign_id AND g.customer_id=s.customer_id AND g.assistant_id=s.assistant_id AND g.status='active'
 JOIN growth_steps st ON st.customer_id=s.customer_id AND st.assistant_id=s.assistant_id AND st.campaign_id=s.campaign_id AND st.sequence_key=s.auto_sequence_key AND st.version=s.auto_sequence_version AND st.step_number=0
 WHERE s.campaign_id=NEW.campaign_id AND s.customer_id=NEW.customer_id AND s.assistant_id=NEW.assistant_id;
END;

-- Active funnels cannot overlap protected acquisition/conversion channels.
ALTER TABLE growth_campaign_settings ADD COLUMN external_consent_enabled INTEGER NOT NULL DEFAULT 0 CHECK(external_consent_enabled IN (0,1));
ALTER TABLE growth_campaign_settings ADD COLUMN consent_attested_at INTEGER;
ALTER TABLE growth_campaign_settings ADD COLUMN consent_attested_by TEXT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_growth_global_general ON growth_campaigns(general_chat_id,status);
CREATE INDEX IF NOT EXISTS idx_growth_global_vip ON growth_campaigns(vip_chat_id,status);
CREATE INDEX IF NOT EXISTS idx_growth_global_studio ON growth_campaigns(studio_chat_id,status);
CREATE TRIGGER IF NOT EXISTS growth_active_channel_scope_insert BEFORE INSERT ON growth_campaigns
WHEN NEW.status='active' AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.status='active' AND g.id<>NEW.id
 AND (g.general_chat_id IN (NEW.general_chat_id,NEW.vip_chat_id,NEW.studio_chat_id) OR g.vip_chat_id IN (NEW.general_chat_id,NEW.vip_chat_id,NEW.studio_chat_id)
 OR g.studio_chat_id IN (NEW.general_chat_id,NEW.vip_chat_id,NEW.studio_chat_id)))
BEGIN SELECT RAISE(ABORT,'growth_channel_overlap'); END;
CREATE TRIGGER IF NOT EXISTS growth_active_channel_scope_update BEFORE UPDATE OF status,general_chat_id,vip_chat_id,studio_chat_id ON growth_campaigns
WHEN NEW.status='active' AND EXISTS(SELECT 1 FROM growth_campaigns g WHERE g.status='active' AND g.id<>NEW.id
 AND (g.general_chat_id IN (NEW.general_chat_id,NEW.vip_chat_id,NEW.studio_chat_id) OR g.vip_chat_id IN (NEW.general_chat_id,NEW.vip_chat_id,NEW.studio_chat_id)
 OR g.studio_chat_id IN (NEW.general_chat_id,NEW.vip_chat_id,NEW.studio_chat_id)))
BEGIN SELECT RAISE(ABORT,'growth_channel_overlap'); END;
CREATE TRIGGER IF NOT EXISTS growth_external_consent_link_changed AFTER UPDATE OF general_invite_url ON growth_campaigns
WHEN OLD.general_invite_url IS NOT NEW.general_invite_url
BEGIN
 UPDATE growth_campaign_settings SET external_consent_enabled=0,consent_attested_at=NULL,consent_attested_by=NULL WHERE campaign_id=NEW.id AND customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id;
END;

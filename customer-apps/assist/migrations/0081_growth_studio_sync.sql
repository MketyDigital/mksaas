-- Preserve content IDs and foreign keys. New state applies only to imported Studio messages.
ALTER TABLE growth_content ADD COLUMN studio_checked_at INTEGER;
ALTER TABLE growth_content ADD COLUMN studio_checked_bot_id TEXT;
ALTER TABLE growth_content ADD COLUMN studio_next_check_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE growth_content ADD COLUMN studio_missing_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE growth_content ADD COLUMN studio_archived_at INTEGER;
ALTER TABLE growth_content ADD COLUMN studio_probe_message_id INTEGER;
ALTER TABLE growth_content ADD COLUMN studio_source_time INTEGER NOT NULL DEFAULT 0;
ALTER TABLE growth_content ADD COLUMN studio_source_update_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE growth_content ADD COLUMN studio_is_current INTEGER NOT NULL DEFAULT 1;

-- Existing actions may reference older revisions; bring their payloads up to date.
UPDATE growth_content AS old SET
 (kind,text,entities_json,telegram_file_id,telegram_file_unique_id,source_bot_id) =
 (SELECT latest.kind,latest.text,latest.entities_json,latest.telegram_file_id,latest.telegram_file_unique_id,latest.source_bot_id
  FROM growth_content latest WHERE latest.customer_id=old.customer_id AND latest.assistant_id=old.assistant_id
   AND latest.campaign_id=old.campaign_id AND latest.source_chat_id=old.source_chat_id AND latest.source_message_id=old.source_message_id
  ORDER BY latest.revision DESC LIMIT 1)
WHERE old.source_chat_id IS NOT NULL AND old.source_message_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM growth_content newer WHERE newer.customer_id=old.customer_id AND newer.assistant_id=old.assistant_id
 AND newer.campaign_id=old.campaign_id AND newer.source_chat_id=old.source_chat_id AND newer.source_message_id=old.source_message_id AND newer.revision>old.revision);

UPDATE growth_content AS co SET studio_source_update_id=(
 SELECT MAX(latest.revision) FROM growth_content latest WHERE latest.customer_id=co.customer_id AND latest.assistant_id=co.assistant_id AND latest.campaign_id=co.campaign_id AND latest.source_chat_id=co.source_chat_id AND latest.source_message_id=co.source_message_id),
 studio_source_time=(SELECT latest.created_at FROM growth_content latest WHERE latest.customer_id=co.customer_id AND latest.assistant_id=co.assistant_id AND latest.campaign_id=co.campaign_id AND latest.source_chat_id=co.source_chat_id AND latest.source_message_id=co.source_message_id ORDER BY latest.revision DESC LIMIT 1),
 studio_is_current=CASE WHEN EXISTS(SELECT 1 FROM growth_content newer WHERE newer.customer_id=co.customer_id AND newer.assistant_id=co.assistant_id AND newer.campaign_id=co.campaign_id AND newer.source_chat_id=co.source_chat_id AND newer.source_message_id=co.source_message_id AND newer.revision>co.revision) THEN 0 ELSE 1 END
 WHERE source_chat_id IS NOT NULL AND source_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_growth_studio_due ON growth_content(studio_next_check_at,customer_id,assistant_id,campaign_id,source_chat_id,source_message_id)
 WHERE source_chat_id IS NOT NULL AND source_message_id IS NOT NULL AND studio_archived_at IS NULL AND studio_is_current=1;

-- Avoid cross-campaign scans for the no-audience-channel safety check.
CREATE INDEX IF NOT EXISTS idx_growth_campaign_general_chat ON growth_campaigns(general_chat_id);
CREATE INDEX IF NOT EXISTS idx_growth_campaign_vip_chat ON growth_campaigns(vip_chat_id);

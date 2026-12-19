-- Native media references and private access belong to the verified bot.
ALTER TABLE growth_content ADD COLUMN source_bot_id TEXT;
CREATE TRIGGER IF NOT EXISTS growth_telegram_transport_changed AFTER UPDATE OF external_id,status ON assistant_channels
WHEN NEW.channel='telegram' AND (OLD.external_id IS NOT NEW.external_id OR (OLD.status='active' AND NEW.status<>'active'))
BEGIN
 UPDATE growth_assistant_policies SET enabled=0,updated_at=unixepoch() WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND enabled=1;
 UPDATE growth_campaigns SET status='paused',updated_at=unixepoch() WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND status='active';
 UPDATE growth_campaign_settings SET verified_at=NULL,updated_at=unixepoch() WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id;
 UPDATE growth_contacts SET reachability='unknown',private_chat_id=NULL,last_private_inbound_at=NULL,reachability_at=unixepoch(),reachability_event_id=0,updated_at=unixepoch()
 WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND OLD.external_id IS NOT NEW.external_id;
 UPDATE growth_join_requests SET welcome_status=CASE WHEN welcome_status='processing' THEN 'unknown' WHEN welcome_status='pending' THEN 'skipped' ELSE welcome_status END,
 approval_status=CASE WHEN approval_status='processing' THEN 'unknown' ELSE 'failed' END,retry_at=NULL,claimed_at=NULL,last_error='telegram_transport_changed'
 WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND approval_status IN ('pending','processing','unknown');
END;

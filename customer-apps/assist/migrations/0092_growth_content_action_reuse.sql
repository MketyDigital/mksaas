-- Persist confirmed Telegram message IDs and serialize content sends by recipient/action/revision.
-- Existing history is retained; old events do not have Telegram message IDs.
ALTER TABLE growth_action_events ADD COLUMN content_revision TEXT;
ALTER TABLE growth_action_events ADD COLUMN telegram_message_id INTEGER;
CREATE UNIQUE INDEX growth_content_revision_claim ON growth_action_events(customer_id,assistant_id,campaign_id,contact_id,action_id,content_revision)
 WHERE content_revision IS NOT NULL AND status IN ('processing','sent','unknown');

-- Preserve all existing action reference rules, except an explicitly direct HTTPS
-- resource with no content ID. API validation remains responsible for URL parsing.
DROP TRIGGER IF EXISTS growth_action_refs_insert;
DROP TRIGGER IF EXISTS growth_action_refs_update;
CREATE TRIGGER IF NOT EXISTS growth_action_refs_insert BEFORE INSERT ON growth_actions
WHEN (NEW.kind='content' AND NOT (COALESCE(json_extract(NEW.config_json,'$.openResourceDirectly'),0)=1 AND json_extract(NEW.config_json,'$.contentId') IS NULL AND COALESCE(json_extract(NEW.config_json,'$.resourceLink.url'),'') LIKE 'https://%' AND length(COALESCE(json_extract(NEW.config_json,'$.resourceLink.label'),''))>0) AND NOT EXISTS(SELECT 1 FROM growth_content co WHERE co.customer_id=NEW.customer_id AND co.assistant_id=NEW.assistant_id AND co.campaign_id=NEW.campaign_id AND co.id=json_extract(NEW.config_json,'$.contentId')))
 OR (NEW.kind='vip' AND NOT EXISTS(SELECT 1 FROM growth_vip_methods m WHERE m.customer_id=NEW.customer_id AND m.assistant_id=NEW.assistant_id AND m.campaign_id=NEW.campaign_id AND m.id=json_extract(NEW.config_json,'$.methodId')))
 OR (NEW.kind='sequence' AND NOT EXISTS(SELECT 1 FROM growth_sequences q WHERE q.customer_id=NEW.customer_id AND q.assistant_id=NEW.assistant_id AND q.campaign_id=NEW.campaign_id AND q.sequence_key=json_extract(NEW.config_json,'$.sequenceKey') AND q.version=json_extract(NEW.config_json,'$.sequenceVersion')))
 OR (NEW.kind='menu' AND EXISTS(SELECT 1 FROM json_each(NEW.config_json,'$.actionKeys') j WHERE NOT EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=NEW.customer_id AND a.assistant_id=NEW.assistant_id AND a.campaign_id=NEW.campaign_id AND a.action_key=j.value)))
BEGIN SELECT RAISE(ABORT,'growth_action_dependency_changed'); END;
CREATE TRIGGER IF NOT EXISTS growth_action_refs_update BEFORE UPDATE OF kind,config_json ON growth_actions
WHEN (NEW.kind='content' AND NOT (COALESCE(json_extract(NEW.config_json,'$.openResourceDirectly'),0)=1 AND json_extract(NEW.config_json,'$.contentId') IS NULL AND COALESCE(json_extract(NEW.config_json,'$.resourceLink.url'),'') LIKE 'https://%' AND length(COALESCE(json_extract(NEW.config_json,'$.resourceLink.label'),''))>0) AND NOT EXISTS(SELECT 1 FROM growth_content co WHERE co.customer_id=NEW.customer_id AND co.assistant_id=NEW.assistant_id AND co.campaign_id=NEW.campaign_id AND co.id=json_extract(NEW.config_json,'$.contentId')))
 OR (NEW.kind='vip' AND NOT EXISTS(SELECT 1 FROM growth_vip_methods m WHERE m.customer_id=NEW.customer_id AND m.assistant_id=NEW.assistant_id AND m.campaign_id=NEW.campaign_id AND m.id=json_extract(NEW.config_json,'$.methodId')))
 OR (NEW.kind='sequence' AND NOT EXISTS(SELECT 1 FROM growth_sequences q WHERE q.customer_id=NEW.customer_id AND q.assistant_id=NEW.assistant_id AND q.campaign_id=NEW.campaign_id AND q.sequence_key=json_extract(NEW.config_json,'$.sequenceKey') AND q.version=json_extract(NEW.config_json,'$.sequenceVersion')))
 OR (NEW.kind='menu' AND EXISTS(SELECT 1 FROM json_each(NEW.config_json,'$.actionKeys') j WHERE NOT EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=NEW.customer_id AND a.assistant_id=NEW.assistant_id AND a.campaign_id=NEW.campaign_id AND a.action_key=j.value)))
BEGIN SELECT RAISE(ABORT,'growth_action_dependency_changed'); END;

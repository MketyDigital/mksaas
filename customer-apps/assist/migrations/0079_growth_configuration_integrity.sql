-- Prevent concurrent draft removal from leaving stale JSON action references.
-- All triggers are additive; no existing rows are modified.
CREATE TRIGGER IF NOT EXISTS growth_action_refs_insert BEFORE INSERT ON growth_actions
WHEN (NEW.kind='content' AND NOT EXISTS(SELECT 1 FROM growth_content co WHERE co.customer_id=NEW.customer_id AND co.assistant_id=NEW.assistant_id AND co.campaign_id=NEW.campaign_id AND co.id=json_extract(NEW.config_json,'$.contentId')))
 OR (NEW.kind='vip' AND NOT EXISTS(SELECT 1 FROM growth_vip_methods m WHERE m.customer_id=NEW.customer_id AND m.assistant_id=NEW.assistant_id AND m.campaign_id=NEW.campaign_id AND m.id=json_extract(NEW.config_json,'$.methodId')))
 OR (NEW.kind='sequence' AND NOT EXISTS(SELECT 1 FROM growth_sequences q WHERE q.customer_id=NEW.customer_id AND q.assistant_id=NEW.assistant_id AND q.campaign_id=NEW.campaign_id AND q.sequence_key=json_extract(NEW.config_json,'$.sequenceKey') AND q.version=json_extract(NEW.config_json,'$.sequenceVersion')))
 OR (NEW.kind='menu' AND EXISTS(SELECT 1 FROM json_each(NEW.config_json,'$.actionKeys') j WHERE NOT EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=NEW.customer_id AND a.assistant_id=NEW.assistant_id AND a.campaign_id=NEW.campaign_id AND a.action_key=j.value)))
BEGIN SELECT RAISE(ABORT,'growth_action_dependency_changed'); END;
CREATE TRIGGER IF NOT EXISTS growth_action_menu_cycle_insert BEFORE INSERT ON growth_actions
WHEN NEW.kind='menu' AND EXISTS(
 WITH RECURSIVE reachable(k) AS (
  SELECT value FROM json_each(NEW.config_json,'$.actionKeys')
  UNION
  SELECT j.value FROM reachable r JOIN growth_actions a ON a.customer_id=NEW.customer_id AND a.assistant_id=NEW.assistant_id AND a.campaign_id=NEW.campaign_id AND a.action_key=r.k AND a.kind='menu',json_each(a.config_json,'$.actionKeys') j
 )
 SELECT 1 FROM reachable WHERE k=NEW.action_key
)
BEGIN SELECT RAISE(ABORT,'growth_menu_cycle'); END;
CREATE TRIGGER IF NOT EXISTS growth_action_refs_update BEFORE UPDATE OF kind,config_json ON growth_actions
WHEN (NEW.kind='content' AND NOT EXISTS(SELECT 1 FROM growth_content co WHERE co.customer_id=NEW.customer_id AND co.assistant_id=NEW.assistant_id AND co.campaign_id=NEW.campaign_id AND co.id=json_extract(NEW.config_json,'$.contentId')))
 OR (NEW.kind='vip' AND NOT EXISTS(SELECT 1 FROM growth_vip_methods m WHERE m.customer_id=NEW.customer_id AND m.assistant_id=NEW.assistant_id AND m.campaign_id=NEW.campaign_id AND m.id=json_extract(NEW.config_json,'$.methodId')))
 OR (NEW.kind='sequence' AND NOT EXISTS(SELECT 1 FROM growth_sequences q WHERE q.customer_id=NEW.customer_id AND q.assistant_id=NEW.assistant_id AND q.campaign_id=NEW.campaign_id AND q.sequence_key=json_extract(NEW.config_json,'$.sequenceKey') AND q.version=json_extract(NEW.config_json,'$.sequenceVersion')))
 OR (NEW.kind='menu' AND EXISTS(SELECT 1 FROM json_each(NEW.config_json,'$.actionKeys') j WHERE NOT EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=NEW.customer_id AND a.assistant_id=NEW.assistant_id AND a.campaign_id=NEW.campaign_id AND a.action_key=j.value)))
BEGIN SELECT RAISE(ABORT,'growth_action_dependency_changed'); END;
CREATE TRIGGER IF NOT EXISTS growth_action_menu_cycle_update BEFORE UPDATE OF kind,config_json ON growth_actions
WHEN NEW.kind='menu' AND EXISTS(
 WITH RECURSIVE reachable(k) AS (
  SELECT value FROM json_each(NEW.config_json,'$.actionKeys')
  UNION
  SELECT j.value FROM reachable r JOIN growth_actions a ON a.customer_id=NEW.customer_id AND a.assistant_id=NEW.assistant_id AND a.campaign_id=NEW.campaign_id AND a.action_key=r.k AND a.kind='menu',json_each(a.config_json,'$.actionKeys') j
 )
 SELECT 1 FROM reachable WHERE k=NEW.action_key
)
BEGIN SELECT RAISE(ABORT,'growth_menu_cycle'); END;
CREATE TRIGGER IF NOT EXISTS growth_campaign_settings_refs_update BEFORE UPDATE OF welcome_action_keys_json ON growth_campaign_settings
WHEN EXISTS(SELECT 1 FROM json_each(NEW.welcome_action_keys_json) j WHERE NOT EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=NEW.customer_id AND a.assistant_id=NEW.assistant_id AND a.campaign_id=NEW.campaign_id AND a.action_key=j.value))
BEGIN SELECT RAISE(ABORT,'growth_action_dependency_changed'); END;
CREATE TRIGGER IF NOT EXISTS growth_steps_refs_insert BEFORE INSERT ON growth_steps
WHEN EXISTS(SELECT 1 FROM json_each(NEW.action_keys_json) j WHERE NOT EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=NEW.customer_id AND a.assistant_id=NEW.assistant_id AND a.campaign_id=NEW.campaign_id AND a.action_key=j.value))
BEGIN SELECT RAISE(ABORT,'growth_action_dependency_changed'); END;
CREATE TRIGGER IF NOT EXISTS growth_steps_refs_update BEFORE UPDATE OF action_keys_json ON growth_steps
WHEN EXISTS(SELECT 1 FROM json_each(NEW.action_keys_json) j WHERE NOT EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=NEW.customer_id AND a.assistant_id=NEW.assistant_id AND a.campaign_id=NEW.campaign_id AND a.action_key=j.value))
BEGIN SELECT RAISE(ABORT,'growth_action_dependency_changed'); END;
CREATE TRIGGER IF NOT EXISTS growth_broadcasts_refs_insert BEFORE INSERT ON growth_broadcasts
WHEN EXISTS(SELECT 1 FROM json_each(NEW.action_keys_json) j WHERE NOT EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=NEW.customer_id AND a.assistant_id=NEW.assistant_id AND a.campaign_id=NEW.campaign_id AND a.action_key=j.value))
BEGIN SELECT RAISE(ABORT,'growth_action_dependency_changed'); END;
CREATE TRIGGER IF NOT EXISTS growth_broadcasts_refs_update BEFORE UPDATE OF action_keys_json ON growth_broadcasts
WHEN EXISTS(SELECT 1 FROM json_each(NEW.action_keys_json) j WHERE NOT EXISTS(SELECT 1 FROM growth_actions a WHERE a.customer_id=NEW.customer_id AND a.assistant_id=NEW.assistant_id AND a.campaign_id=NEW.campaign_id AND a.action_key=j.value))
BEGIN SELECT RAISE(ABORT,'growth_action_dependency_changed'); END;

-- Optimistic edit token for direct sequence edits, not another sequence version.
ALTER TABLE growth_sequences ADD COLUMN edit_token TEXT;

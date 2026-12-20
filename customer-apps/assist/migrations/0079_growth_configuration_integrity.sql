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

-- A campaign reset must not erase a recipient's earlier marketing withdrawal.
-- This minimal record is separate from campaign history and follows assistant deletion.
CREATE TABLE IF NOT EXISTS growth_deleted_contact_withdrawals (
 customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
 assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
 telegram_user_id TEXT NOT NULL,
 withdrawn_at INTEGER NOT NULL,
 PRIMARY KEY(customer_id,assistant_id,telegram_user_id)
);
CREATE TRIGGER IF NOT EXISTS growth_keep_deleted_withdrawal BEFORE DELETE ON growth_contacts
WHEN OLD.consent_state='withdrawn'
 AND EXISTS(SELECT 1 FROM assistants a WHERE a.id=OLD.assistant_id AND a.customer_id=OLD.customer_id)
 AND EXISTS(SELECT 1 FROM customers c WHERE c.id=OLD.customer_id)
BEGIN
 INSERT INTO growth_deleted_contact_withdrawals(customer_id,assistant_id,telegram_user_id,withdrawn_at)
 VALUES(OLD.customer_id,OLD.assistant_id,OLD.telegram_user_id,COALESCE(OLD.consent_at,OLD.updated_at))
 ON CONFLICT(customer_id,assistant_id,telegram_user_id) DO UPDATE SET withdrawn_at=MAX(withdrawn_at,excluded.withdrawn_at);
END;
CREATE TRIGGER IF NOT EXISTS growth_restore_deleted_withdrawal AFTER INSERT ON growth_contacts
WHEN EXISTS(SELECT 1 FROM growth_deleted_contact_withdrawals w WHERE w.customer_id=NEW.customer_id AND w.assistant_id=NEW.assistant_id AND w.telegram_user_id=NEW.telegram_user_id)
BEGIN
 UPDATE growth_contacts SET consent_state='withdrawn',consent_source='prior_campaign_withdrawal',
 consent_at=(SELECT w.withdrawn_at FROM growth_deleted_contact_withdrawals w WHERE w.customer_id=NEW.customer_id AND w.assistant_id=NEW.assistant_id AND w.telegram_user_id=NEW.telegram_user_id)
 WHERE id=NEW.id AND customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND campaign_id=NEW.campaign_id;
 DELETE FROM growth_enrollments WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND campaign_id=NEW.campaign_id AND contact_id=NEW.id;
END;
-- Guard both possible orders of the existing AFTER INSERT enrollment trigger.
CREATE TRIGGER IF NOT EXISTS growth_no_enroll_after_deleted_withdrawal BEFORE INSERT ON growth_enrollments
WHEN EXISTS(SELECT 1 FROM growth_contacts ct JOIN growth_deleted_contact_withdrawals w ON w.customer_id=ct.customer_id AND w.assistant_id=ct.assistant_id AND w.telegram_user_id=ct.telegram_user_id WHERE ct.customer_id=NEW.customer_id AND ct.assistant_id=NEW.assistant_id AND ct.campaign_id=NEW.campaign_id AND ct.id=NEW.contact_id AND ct.consent_state='withdrawn')
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER IF NOT EXISTS growth_clear_deleted_withdrawal AFTER UPDATE OF consent_state ON growth_contacts
WHEN NEW.consent_state='granted' AND NEW.consent_source='telegram_explicit_subscribe' AND NEW.consent_at IS NOT NULL
BEGIN
 DELETE FROM growth_deleted_contact_withdrawals WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND telegram_user_id=NEW.telegram_user_id AND withdrawn_at<NEW.consent_at;
END;

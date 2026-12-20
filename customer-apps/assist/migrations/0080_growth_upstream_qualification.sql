-- Replace only Growth enrollment triggers. Existing enrollments and delivery history remain intact.
DROP TRIGGER IF EXISTS growth_auto_enroll_insert;
DROP TRIGGER IF EXISTS growth_auto_enroll_update;
CREATE TRIGGER IF NOT EXISTS growth_auto_enroll_insert AFTER INSERT ON growth_contacts
WHEN NEW.reachability='eligible' AND NEW.private_chat_id IS NOT NULL AND NEW.consent_state<>'withdrawn'
BEGIN
 INSERT OR IGNORE INTO growth_enrollments(id,customer_id,assistant_id,campaign_id,contact_id,sequence_key,version,next_step,next_due_at,status)
 SELECT lower(hex(randomblob(16))),NEW.customer_id,NEW.assistant_id,NEW.campaign_id,NEW.id,s.auto_sequence_key,s.auto_sequence_version,0,unixepoch()+st.delay_seconds,'active'
 FROM growth_campaign_settings s JOIN growth_campaigns g ON g.id=s.campaign_id AND g.customer_id=s.customer_id AND g.assistant_id=s.assistant_id AND g.status='active'
 JOIN growth_steps st ON st.customer_id=s.customer_id AND st.assistant_id=s.assistant_id AND st.campaign_id=s.campaign_id AND st.sequence_key=s.auto_sequence_key AND st.version=s.auto_sequence_version AND st.step_number=0
 WHERE s.campaign_id=NEW.campaign_id AND s.customer_id=NEW.customer_id AND s.assistant_id=NEW.assistant_id
 AND (NEW.consent_state='granted' OR (s.external_consent_enabled=1 AND s.consent_attested_at IS NOT NULL))
 AND NOT EXISTS(SELECT 1 FROM growth_deleted_contact_withdrawals w WHERE w.customer_id=NEW.customer_id AND w.assistant_id=NEW.assistant_id AND w.telegram_user_id=NEW.telegram_user_id);
END;
CREATE TRIGGER IF NOT EXISTS growth_auto_enroll_update AFTER UPDATE OF reachability,consent_state,private_chat_id ON growth_contacts
WHEN NEW.reachability='eligible' AND NEW.private_chat_id IS NOT NULL AND NEW.consent_state<>'withdrawn'
BEGIN
 INSERT OR IGNORE INTO growth_enrollments(id,customer_id,assistant_id,campaign_id,contact_id,sequence_key,version,next_step,next_due_at,status)
 SELECT lower(hex(randomblob(16))),NEW.customer_id,NEW.assistant_id,NEW.campaign_id,NEW.id,s.auto_sequence_key,s.auto_sequence_version,0,unixepoch()+st.delay_seconds,'active'
 FROM growth_campaign_settings s JOIN growth_campaigns g ON g.id=s.campaign_id AND g.customer_id=s.customer_id AND g.assistant_id=s.assistant_id AND g.status='active'
 JOIN growth_steps st ON st.customer_id=s.customer_id AND st.assistant_id=s.assistant_id AND st.campaign_id=s.campaign_id AND st.sequence_key=s.auto_sequence_key AND st.version=s.auto_sequence_version AND st.step_number=0
 WHERE s.campaign_id=NEW.campaign_id AND s.customer_id=NEW.customer_id AND s.assistant_id=NEW.assistant_id
 AND (NEW.consent_state='granted' OR (s.external_consent_enabled=1 AND s.consent_attested_at IS NOT NULL))
 AND NOT EXISTS(SELECT 1 FROM growth_deleted_contact_withdrawals w WHERE w.customer_id=NEW.customer_id AND w.assistant_id=NEW.assistant_id AND w.telegram_user_id=NEW.telegram_user_id);
END;

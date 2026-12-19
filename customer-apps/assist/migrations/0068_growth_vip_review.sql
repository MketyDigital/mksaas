-- Capture/approval recovery, one open verification per actual private conversation.
CREATE UNIQUE INDEX IF NOT EXISTS idx_growth_one_vip_conversation ON growth_vip_applications(customer_id,assistant_id,conversation_id)
 WHERE status IN ('awaiting_evidence','capturing','evidence_ready','review');
ALTER TABLE growth_vip_applications ADD COLUMN review_retry_at INTEGER;
ALTER TABLE growth_vip_applications ADD COLUMN review_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE growth_vip_applications ADD COLUMN notice_status TEXT NOT NULL DEFAULT 'pending' CHECK(notice_status IN ('pending','processing','attempted','unknown'));
ALTER TABLE growth_vip_applications ADD COLUMN notice_claimed_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_growth_review_due ON growth_vip_applications(review_retry_at,id) WHERE status='evidence_ready' AND review_retry_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_growth_notice_due ON growth_vip_applications(updated_at,id) WHERE status='review' AND notice_status='pending';
CREATE TRIGGER IF NOT EXISTS growth_vip_application_scope BEFORE INSERT ON growth_vip_applications
WHEN NOT EXISTS(SELECT 1 FROM growth_contacts ct JOIN conversations cv ON cv.id=NEW.conversation_id AND cv.customer_id=ct.customer_id AND cv.assistant_id=ct.assistant_id AND cv.channel='telegram' AND cv.external_conversation_id=ct.private_chat_id
 WHERE ct.id=NEW.contact_id AND ct.customer_id=NEW.customer_id AND ct.assistant_id=NEW.assistant_id AND ct.campaign_id=NEW.campaign_id)
BEGIN SELECT RAISE(ABORT,'growth_vip_conversation_scope_mismatch'); END;

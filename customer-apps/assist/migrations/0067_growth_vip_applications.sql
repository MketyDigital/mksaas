-- VIP evidence and approval mapping. Never grants VIP directly from user input.
CREATE TABLE IF NOT EXISTS growth_vip_methods (
 id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, assistant_id TEXT NOT NULL, campaign_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('partner_signup','retag','verified_purchase','custom')),
 name TEXT NOT NULL, instructions TEXT NOT NULL,
 require_photo INTEGER NOT NULL DEFAULT 1 CHECK(require_photo IN (0,1)),
 require_reference INTEGER NOT NULL DEFAULT 1 CHECK(require_reference IN (0,1)),
 created_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,campaign_id,id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS growth_vip_applications (
 id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, assistant_id TEXT NOT NULL, campaign_id TEXT NOT NULL,
 contact_id TEXT NOT NULL, method_id TEXT NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'awaiting_evidence' CHECK(status IN ('awaiting_evidence','capturing','evidence_ready','review','approved','rejected','expired','cancelled')),
 evidence_text TEXT, evidence_r2_key TEXT, evidence_message_id TEXT, evidence_update_id TEXT, capture_started_at INTEGER,
 approval_id TEXT REFERENCES human_approval_requests(id) ON DELETE SET NULL,
 invite_status TEXT NOT NULL DEFAULT 'pending' CHECK(invite_status IN ('pending','processing','sent','unknown','failed','not_needed')),
 invite_attempts INTEGER NOT NULL DEFAULT 0, invite_retry_at INTEGER, invite_claimed_at INTEGER,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,campaign_id,id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id,contact_id) REFERENCES growth_contacts(customer_id,assistant_id,campaign_id,id) ON DELETE CASCADE,
 FOREIGN KEY(customer_id,assistant_id,campaign_id,method_id) REFERENCES growth_vip_methods(customer_id,assistant_id,campaign_id,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_growth_one_open_vip ON growth_vip_applications(customer_id,assistant_id,campaign_id,contact_id) WHERE status IN ('awaiting_evidence','capturing','evidence_ready','review');
CREATE INDEX IF NOT EXISTS idx_growth_vip_inbound ON growth_vip_applications(customer_id,assistant_id,conversation_id,status);
CREATE INDEX IF NOT EXISTS idx_growth_vip_evidence_ready ON growth_vip_applications(updated_at,id) WHERE status='evidence_ready';
CREATE INDEX IF NOT EXISTS idx_growth_vip_expiry ON growth_vip_applications(expires_at,id) WHERE status IN ('awaiting_evidence','capturing','evidence_ready','review');
CREATE INDEX IF NOT EXISTS idx_growth_vip_invite_due ON growth_vip_applications(invite_retry_at,id) WHERE status='approved' AND invite_status IN ('pending','processing');
ALTER TABLE growth_vip_entitlements ADD COLUMN application_id TEXT REFERENCES growth_vip_applications(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_growth_entitlement_application ON growth_vip_entitlements(application_id) WHERE application_id IS NOT NULL;
-- Verify that the existing Human Approval really belongs to this applicant, method and conversation.
CREATE TRIGGER IF NOT EXISTS growth_vip_entitlement_scope BEFORE INSERT ON growth_vip_entitlements
WHEN NOT EXISTS (
 SELECT 1 FROM growth_vip_applications app
 JOIN growth_vip_methods m ON m.id=app.method_id AND m.customer_id=app.customer_id AND m.assistant_id=app.assistant_id AND m.campaign_id=app.campaign_id
 JOIN human_approval_requests h ON h.id=NEW.approval_id AND h.customer_id=app.customer_id AND h.assistant_id=app.assistant_id AND h.conversation_id=app.conversation_id
 JOIN growth_contacts ct ON ct.id=app.contact_id AND ct.customer_id=app.customer_id AND ct.assistant_id=app.assistant_id AND ct.campaign_id=app.campaign_id
 JOIN conversations cv ON cv.id=app.conversation_id AND cv.customer_id=app.customer_id AND cv.assistant_id=app.assistant_id AND cv.channel='telegram' AND cv.external_conversation_id=ct.private_chat_id AND cv.business_connection_id IS NULL
 WHERE app.id=NEW.application_id AND app.customer_id=NEW.customer_id AND app.assistant_id=NEW.assistant_id AND app.campaign_id=NEW.campaign_id AND app.contact_id=NEW.contact_id
 AND m.kind=NEW.method AND h.requested_by='growth:'||app.id
 AND ((m.kind IN ('partner_signup','retag') AND h.kind='verify_partner_signup') OR (m.kind='verified_purchase' AND h.kind='verify_payment') OR (m.kind='custom' AND h.kind='custom'))
 AND EXISTS(SELECT 1 FROM json_each(h.evidence_message_ids_json) WHERE value=app.evidence_message_id)
 AND NEW.status='pending'
)
BEGIN SELECT RAISE(ABORT,'growth_vip_approval_scope_mismatch'); END;
-- Existing portal and Telegram decisions write their audit atomically.
-- Split triggers avoid nested CASE END ambiguity in the Wrangler migration parser.
CREATE TRIGGER IF NOT EXISTS growth_vip_approved_audit AFTER INSERT ON human_approval_audit
WHEN NEW.action='approved'
BEGIN
 UPDATE growth_vip_entitlements SET status='granted',updated_at=NEW.created_at
 WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND approval_id=NEW.approval_id AND status='pending'
 AND EXISTS(SELECT 1 FROM human_approval_requests h WHERE h.id=NEW.approval_id AND h.customer_id=NEW.customer_id AND h.assistant_id=NEW.assistant_id
 AND h.status='approved' AND h.decided_by_user_id=NEW.actor_user_id AND h.decided_at IS NOT NULL AND h.decided_at<h.expires_at);
END;
CREATE TRIGGER IF NOT EXISTS growth_vip_rejected_audit AFTER INSERT ON human_approval_audit
WHEN NEW.action IN ('rejected','answered','cancelled')
BEGIN
 UPDATE growth_vip_entitlements SET status='rejected',updated_at=NEW.created_at
 WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND approval_id=NEW.approval_id AND status='pending'
 AND EXISTS(SELECT 1 FROM human_approval_requests h WHERE h.id=NEW.approval_id AND h.customer_id=NEW.customer_id AND h.assistant_id=NEW.assistant_id AND h.status=NEW.action);
END;
CREATE TRIGGER IF NOT EXISTS growth_vip_expired_audit AFTER INSERT ON human_approval_audit
WHEN NEW.action='expired'
BEGIN
 UPDATE growth_vip_entitlements SET status='expired',updated_at=NEW.created_at
 WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND approval_id=NEW.approval_id AND status='pending'
 AND EXISTS(SELECT 1 FROM human_approval_requests h WHERE h.id=NEW.approval_id AND h.customer_id=NEW.customer_id AND h.assistant_id=NEW.assistant_id AND h.status='expired');
END;
CREATE TRIGGER IF NOT EXISTS growth_vip_application_approved AFTER UPDATE OF status ON growth_vip_entitlements
WHEN OLD.status='pending' AND NEW.status='granted'
BEGIN
 UPDATE growth_vip_applications SET status='approved',updated_at=NEW.updated_at,invite_retry_at=NEW.updated_at
 WHERE id=NEW.application_id AND customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND campaign_id=NEW.campaign_id AND contact_id=NEW.contact_id AND status IN ('evidence_ready','review');
END;
CREATE TRIGGER IF NOT EXISTS growth_vip_application_rejected AFTER UPDATE OF status ON growth_vip_entitlements
WHEN OLD.status='pending' AND NEW.status='rejected'
BEGIN
 UPDATE growth_vip_applications SET status='rejected',updated_at=NEW.updated_at,invite_retry_at=NULL
 WHERE id=NEW.application_id AND customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND campaign_id=NEW.campaign_id AND contact_id=NEW.contact_id AND status IN ('evidence_ready','review');
END;
CREATE TRIGGER IF NOT EXISTS growth_vip_application_expired AFTER UPDATE OF status ON growth_vip_entitlements
WHEN OLD.status='pending' AND NEW.status='expired'
BEGIN
 UPDATE growth_vip_applications SET status='expired',updated_at=NEW.updated_at,invite_retry_at=NULL
 WHERE id=NEW.application_id AND customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND campaign_id=NEW.campaign_id AND contact_id=NEW.contact_id AND status IN ('evidence_ready','review');
END;
CREATE TRIGGER IF NOT EXISTS growth_vip_approval_deleted BEFORE DELETE ON human_approval_requests
BEGIN
 UPDATE growth_vip_applications SET status='cancelled',invite_retry_at=NULL WHERE approval_id=OLD.id AND customer_id=OLD.customer_id AND assistant_id=OLD.assistant_id;
 DELETE FROM growth_vip_entitlements WHERE approval_id=OLD.id AND customer_id=OLD.customer_id AND assistant_id=OLD.assistant_id;
END;

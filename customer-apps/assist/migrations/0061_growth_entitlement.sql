-- Operator entitlement and independent owner opt-in. Defaults off.
ALTER TABLE feature_policy ADD COLUMN growth_campaigns_enabled INTEGER NOT NULL DEFAULT 0 CHECK(growth_campaigns_enabled IN (0,1));
CREATE TABLE IF NOT EXISTS growth_assistant_policies (
 assistant_id TEXT PRIMARY KEY REFERENCES assistants(id) ON DELETE CASCADE,
 customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 updated_at INTEGER NOT NULL,
 updated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_growth_assistant_policies_customer ON growth_assistant_policies(customer_id,enabled);
-- Defense in depth: reject cross-tenant parent combinations even on direct SQL writes.
CREATE TRIGGER IF NOT EXISTS growth_policy_scope_insert BEFORE INSERT ON growth_assistant_policies
WHEN NOT EXISTS (SELECT 1 FROM assistants a WHERE a.id=NEW.assistant_id AND a.customer_id=NEW.customer_id)
BEGIN SELECT RAISE(ABORT,'growth_assistant_scope_mismatch'); END;
CREATE TRIGGER IF NOT EXISTS growth_policy_scope_update BEFORE UPDATE ON growth_assistant_policies
WHEN NOT EXISTS (SELECT 1 FROM assistants a WHERE a.id=NEW.assistant_id AND a.customer_id=NEW.customer_id)
BEGIN SELECT RAISE(ABORT,'growth_assistant_scope_mismatch'); END;
CREATE TRIGGER IF NOT EXISTS growth_campaign_scope_insert BEFORE INSERT ON growth_campaigns
WHEN NOT EXISTS (SELECT 1 FROM assistants a WHERE a.id=NEW.assistant_id AND a.customer_id=NEW.customer_id)
BEGIN SELECT RAISE(ABORT,'growth_assistant_scope_mismatch'); END;
CREATE TRIGGER IF NOT EXISTS growth_campaign_scope_update BEFORE UPDATE ON growth_campaigns
WHEN NOT EXISTS (SELECT 1 FROM assistants a WHERE a.id=NEW.assistant_id AND a.customer_id=NEW.customer_id)
BEGIN SELECT RAISE(ABORT,'growth_assistant_scope_mismatch'); END;
-- Revoking operator entitlement requires a fresh owner opt-in and explicit campaign resume.
CREATE TRIGGER IF NOT EXISTS growth_entitlement_revoked AFTER UPDATE OF growth_campaigns_enabled ON feature_policy
WHEN OLD.growth_campaigns_enabled=1 AND NEW.growth_campaigns_enabled=0
BEGIN
 UPDATE growth_assistant_policies SET enabled=0,updated_at=unixepoch() WHERE customer_id=NEW.customer_id AND enabled=1;
 UPDATE growth_campaigns SET status='paused',updated_at=unixepoch() WHERE customer_id=NEW.customer_id AND status='active';
END;
CREATE TRIGGER IF NOT EXISTS growth_assistant_disabled AFTER UPDATE OF enabled ON growth_assistant_policies
WHEN OLD.enabled=1 AND NEW.enabled=0
BEGIN
 UPDATE growth_campaigns SET status='paused',updated_at=unixepoch()
 WHERE customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND status='active';
END;

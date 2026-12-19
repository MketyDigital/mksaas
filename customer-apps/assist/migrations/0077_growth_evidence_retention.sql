-- Owner-opted-in retention applies prospectively to reviewed evidence only.
CREATE TABLE IF NOT EXISTS growth_evidence_retention (
 customer_id TEXT NOT NULL,assistant_id TEXT NOT NULL,campaign_id TEXT NOT NULL,
 days INTEGER NOT NULL CHECK(days BETWEEN 30 AND 365),version TEXT NOT NULL,
 configured_by TEXT REFERENCES users(id) ON DELETE SET NULL,configured_at INTEGER NOT NULL,
 PRIMARY KEY(customer_id,assistant_id,campaign_id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
);
ALTER TABLE growth_vip_applications ADD COLUMN evidence_retention_due_at INTEGER;
ALTER TABLE growth_vip_applications ADD COLUMN evidence_retention_version TEXT;
ALTER TABLE growth_vip_applications ADD COLUMN evidence_hold INTEGER NOT NULL DEFAULT 0 CHECK(evidence_hold IN (0,1));
ALTER TABLE growth_vip_applications ADD COLUMN evidence_purge_retry_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_growth_evidence_due ON growth_vip_applications(evidence_retention_due_at,id)
 WHERE evidence_retention_due_at IS NOT NULL AND evidence_hold=0 AND evidence_purge_requested_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_growth_evidence_retry ON growth_vip_applications(evidence_purge_retry_at,id)
 WHERE evidence_purge_requested_at IS NOT NULL AND evidence_purged_at IS NULL AND evidence_purge_retry_at IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS growth_schedule_evidence_retention AFTER UPDATE OF status ON growth_vip_applications
WHEN OLD.status NOT IN ('approved','rejected') AND NEW.status IN ('approved','rejected') AND NEW.approval_id IS NOT NULL
 AND (NEW.evidence_text IS NOT NULL OR NEW.evidence_r2_key IS NOT NULL)
 AND EXISTS(SELECT 1 FROM growth_evidence_retention r WHERE r.customer_id=NEW.customer_id AND r.assistant_id=NEW.assistant_id AND r.campaign_id=NEW.campaign_id)
BEGIN
 UPDATE growth_vip_applications SET
 evidence_retention_due_at=NEW.updated_at+(SELECT days*86400 FROM growth_evidence_retention r WHERE r.customer_id=NEW.customer_id AND r.assistant_id=NEW.assistant_id AND r.campaign_id=NEW.campaign_id),
 evidence_retention_version=(SELECT version FROM growth_evidence_retention r WHERE r.customer_id=NEW.customer_id AND r.assistant_id=NEW.assistant_id AND r.campaign_id=NEW.campaign_id)
 WHERE id=NEW.id AND customer_id=NEW.customer_id AND assistant_id=NEW.assistant_id AND campaign_id=NEW.campaign_id;
END;

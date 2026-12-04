-- Expired alert leases should never walk all previously completed alerts.
CREATE INDEX IF NOT EXISTS idx_owner_credit_alert_processing_lease
 ON owner_credit_alert_outbox(lease_expires_at,created_at,id)
 WHERE status='processing';

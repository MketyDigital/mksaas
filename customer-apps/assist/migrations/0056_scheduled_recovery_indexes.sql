-- Indexed active-only maintenance; terminal jobs are never scanned.
CREATE INDEX IF NOT EXISTS idx_reply_jobs_recovery_due
 ON reply_jobs(CASE WHEN last_enqueued_at IS NULL THEN due_at ELSE MAX(due_at,last_enqueued_at)+120 END,id)
 WHERE status IN ('pending','retry');
CREATE INDEX IF NOT EXISTS idx_reply_jobs_processing_lease
 ON reply_jobs(locked_at,id) WHERE status='processing' AND locked_at IS NOT NULL;
-- The synchronization job considers only active Telegram channels.
CREATE INDEX IF NOT EXISTS idx_assist_telegram_sync_channels
 ON assistant_channels(updated_at,assistant_id,customer_id) WHERE channel='telegram' AND status='active';

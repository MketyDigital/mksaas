-- Durable reminder send claim. No historical row deletion or status rewrite.
-- A crashed send is ambiguous and must not be dispatched again automatically.
ALTER TABLE reminders ADD COLUMN delivery_claimed_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_reminders_sending_lease
  ON reminders(delivery_claimed_at,id) WHERE status='sending';

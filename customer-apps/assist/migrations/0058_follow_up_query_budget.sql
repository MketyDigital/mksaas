-- Match the latest-candidate lookup without scanning other conversations or sorting history.
CREATE INDEX IF NOT EXISTS idx_follow_up_candidates_latest
 ON follow_up_candidates(customer_id,assistant_id,conversation_id,created_at);
-- Only ambiguous active deliveries participate in stale-lease recovery.
CREATE INDEX IF NOT EXISTS idx_follow_up_events_processing_lease
 ON follow_up_events(claimed_at) WHERE status='processing';

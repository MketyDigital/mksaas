-- Rare owner-triggered operations only; no new per-event writes.
ALTER TABLE growth_analytics_links ADD COLUMN invite_attempt_id TEXT;
ALTER TABLE growth_analytics_links ADD COLUMN invite_attempt_at INTEGER;
ALTER TABLE growth_analytics_links ADD COLUMN invite_attempt_state TEXT CHECK(invite_attempt_state IN ('creating','uncertain','unpublished','complete','resolved'));
ALTER TABLE growth_analytics_links ADD COLUMN invite_attempt_url TEXT;
ALTER TABLE growth_analytics_links ADD COLUMN invite_attempt_bot_id TEXT;
ALTER TABLE growth_analytics_links ADD COLUMN invite_attempt_chat_id TEXT;
CREATE INDEX growth_analytics_invite_reconcile ON growth_analytics_links(customer_id,invite_attempt_at DESC) WHERE invite_attempt_state IN ('creating','uncertain','unpublished');

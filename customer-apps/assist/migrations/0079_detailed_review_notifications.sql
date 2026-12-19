-- Existing generic operations notifications remain unchanged until opted in.
ALTER TABLE human_ops_destinations ADD COLUMN detailed_review_alerts INTEGER NOT NULL DEFAULT 0 CHECK(detailed_review_alerts IN (0,1));
ALTER TABLE human_approval_notification_preferences ADD COLUMN detailed_vip_evidence INTEGER NOT NULL DEFAULT 0 CHECK(detailed_vip_evidence IN (0,1));

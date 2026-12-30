-- Draft analytics only; subject projection is independent from operational contacts/consent.
CREATE TABLE growth_analytics_subjects (
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 telegram_user_id TEXT NOT NULL,
 entry_at INTEGER,
 entry_id INTEGER,
 entry_kind TEXT,
 source_key TEXT NOT NULL DEFAULT '',
 last_seen INTEGER NOT NULL,
 general_request INTEGER NOT NULL DEFAULT -1,
 general_join INTEGER NOT NULL DEFAULT -1,
 bot_start INTEGER NOT NULL DEFAULT -1,
 vip_application INTEGER NOT NULL DEFAULT -1,
 vip_evidence INTEGER NOT NULL DEFAULT -1,
 vip_approved INTEGER NOT NULL DEFAULT -1,
 vip_request INTEGER NOT NULL DEFAULT -1,
 vip_join INTEGER NOT NULL DEFAULT -1,
 PRIMARY KEY(customer_id,assistant_id,campaign_id,telegram_user_id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX growth_analytics_subject_retention ON growth_analytics_subjects(last_seen);
CREATE TABLE growth_analytics_cohort_days (
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 day INTEGER NOT NULL,
 source_key TEXT NOT NULL,
 entered INTEGER NOT NULL DEFAULT 0,
 general_request INTEGER NOT NULL DEFAULT 0,
 general_join INTEGER NOT NULL DEFAULT 0,
 bot_start INTEGER NOT NULL DEFAULT 0,
 vip_application INTEGER NOT NULL DEFAULT 0,
 vip_evidence INTEGER NOT NULL DEFAULT 0,
 vip_approved INTEGER NOT NULL DEFAULT 0,
 vip_request INTEGER NOT NULL DEFAULT 0,
 vip_join INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(customer_id,assistant_id,campaign_id,day,source_key),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX growth_analytics_cohort_retention ON growth_analytics_cohort_days(day);
-- Erase individual projection when a known contact is deleted. Historical anonymous totals remain.
CREATE TRIGGER growth_analytics_subject_deleted AFTER DELETE ON growth_contacts
BEGIN
 DELETE FROM growth_analytics_subjects WHERE customer_id=OLD.customer_id AND assistant_id=OLD.assistant_id AND campaign_id=OLD.campaign_id AND telegram_user_id=OLD.telegram_user_id;
END;

CREATE TABLE owner_notification_preferences_next (
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('handoff','reminder_failure','channel_health','follow_up_action')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(customer_id,user_id,kind)
);

INSERT INTO owner_notification_preferences_next(customer_id,user_id,kind,enabled,updated_at)
SELECT customer_id,user_id,kind,enabled,updated_at FROM owner_notification_preferences;

DROP TABLE owner_notification_preferences;
ALTER TABLE owner_notification_preferences_next RENAME TO owner_notification_preferences;

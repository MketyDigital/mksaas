ALTER TABLE feature_policy
  ADD COLUMN conversation_followups_enabled INTEGER NOT NULL DEFAULT 0 CHECK (conversation_followups_enabled IN (0,1));


CREATE TABLE IF NOT EXISTS follow_up_policies (
  assistant_id TEXT PRIMARY KEY REFERENCES assistants(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  automatic_enabled INTEGER NOT NULL DEFAULT 0 CHECK (automatic_enabled IN (0,1)),
  default_delay_minutes INTEGER NOT NULL DEFAULT 1080 CHECK (default_delay_minutes BETWEEN 60 AND 1439),
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_follow_up_policies_customer ON follow_up_policies(customer_id,enabled);


CREATE TABLE IF NOT EXISTS conversation_opportunities (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  explanation TEXT NOT NULL,
  confidence REAL NOT NULL CHECK (confidence BETWEEN 0 AND 1),
  evidence_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  last_analysed_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('active','scheduled','waiting_for_customer_interaction','owner_action_required','paused','resolved','dismissed','ended')),
  draft_text TEXT,
  next_action_at INTEGER,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  explicit_timing INTEGER NOT NULL DEFAULT 0 CHECK (explicit_timing IN (0,1)),
  blocked_reason TEXT,
  resolution_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  resolved_at INTEGER

ALTER TABLE feature_policy
  ADD COLUMN conversation_followups_enabled INTEGER NOT NULL DEFAULT 0 CHECK (conversation_followups_enabled IN (0,1));

CREATE TABLE IF NOT EXISTS follow_up_policies (
  assistant_id TEXT PRIMARY KEY REFERENCES assistants(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  automatic_enabled INTEGER NOT NULL DEFAULT 0 CHECK (automatic_enabled IN (0,1)),
  timezone TEXT NOT NULL DEFAULT 'UTC',
  quiet_start_hour INTEGER,
  quiet_end_hour INTEGER,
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
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_follow_up_one_active_per_conversation
  ON conversation_opportunities(customer_id,assistant_id,conversation_id)
  WHERE status IN ('active','scheduled','waiting_for_customer_interaction','owner_action_required','paused');
CREATE INDEX IF NOT EXISTS idx_follow_up_opportunities_customer_status
  ON conversation_opportunities(customer_id,status,updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_follow_up_opportunities_due
  ON conversation_opportunities(status,next_action_at);

CREATE TABLE IF NOT EXISTS follow_up_candidates (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  due_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','analysed','ignored','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(customer_id,message_id)
);
CREATE INDEX IF NOT EXISTS idx_follow_up_candidates_due
  ON follow_up_candidates(status,due_at,created_at);
CREATE INDEX IF NOT EXISTS idx_follow_up_candidates_claim
  ON follow_up_candidates(status,claimed_at);
CREATE INDEX IF NOT EXISTS idx_follow_up_candidates_conversation
  ON follow_up_candidates(customer_id,assistant_id,conversation_id,status,created_at);

CREATE TABLE IF NOT EXISTS follow_up_events (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  opportunity_id TEXT NOT NULL REFERENCES conversation_opportunities(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('automatic','owner_now','owner_wait')),
  status TEXT NOT NULL CHECK (status IN ('scheduled','processing','sent','blocked','owner_action_required','superseded','failed')),
  scheduled_at INTEGER NOT NULL,
  draft_text TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  claimed_at INTEGER,
  sent_at INTEGER,
  blocked_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_follow_up_events_due
  ON follow_up_events(status,scheduled_at,created_at);
CREATE INDEX IF NOT EXISTS idx_follow_up_events_opportunity
  ON follow_up_events(opportunity_id,attempt_number);

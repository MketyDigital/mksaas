-- Additive, inactive-by-default growth foundation. No existing tables modified.
CREATE TABLE IF NOT EXISTS growth_campaigns (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
 assistant_id TEXT NOT NULL REFERENCES assistants(id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','paused','archived')),
 acquisition_mode TEXT NOT NULL DEFAULT 'channel_first' CHECK(acquisition_mode IN ('channel_first','bot_first')),
 general_chat_id TEXT NOT NULL,
 vip_chat_id TEXT NOT NULL,
 studio_chat_id TEXT,
 general_invite_url TEXT,
 vip_invite_url TEXT,
 admin_chat_url TEXT,
 consent_source TEXT,
 timezone TEXT NOT NULL DEFAULT 'UTC',
 auto_approve INTEGER NOT NULL DEFAULT 0 CHECK(auto_approve IN (0,1)),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,id),
 CHECK(general_chat_id<>vip_chat_id),
 CHECK(studio_chat_id IS NULL OR (studio_chat_id<>general_chat_id AND studio_chat_id<>vip_chat_id))
);
CREATE INDEX IF NOT EXISTS idx_growth_campaigns_channel ON growth_campaigns(customer_id,assistant_id,general_chat_id,status);
CREATE INDEX IF NOT EXISTS idx_growth_campaigns_vip ON growth_campaigns(customer_id,assistant_id,vip_chat_id,status);
CREATE INDEX IF NOT EXISTS idx_growth_campaigns_studio ON growth_campaigns(customer_id,assistant_id,studio_chat_id,status);
CREATE TABLE IF NOT EXISTS growth_content (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 source_chat_id TEXT,
 source_message_id TEXT,
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 kind TEXT NOT NULL CHECK(kind IN ('text','photo','video')),
 text TEXT NOT NULL DEFAULT '',
 entities_json TEXT NOT NULL DEFAULT '[]',
 telegram_file_id TEXT,
 telegram_file_unique_id TEXT,
 created_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,campaign_id,id),
 UNIQUE(customer_id,assistant_id,campaign_id,source_chat_id,source_message_id,revision),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE,
 CHECK((kind='text' AND length(text)>0) OR (kind IN ('photo','video') AND telegram_file_id IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS growth_actions (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 action_key TEXT NOT NULL CHECK(length(action_key) BETWEEN 1 AND 48),
 label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 120),
 kind TEXT NOT NULL CHECK(kind IN ('content','menu','sequence','vip','ai','human','url')),
 config_json TEXT NOT NULL DEFAULT '{}',
 created_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,campaign_id,id),
 UNIQUE(customer_id,assistant_id,action_key),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS growth_contacts (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 telegram_user_id TEXT NOT NULL,
 private_chat_id TEXT,
 first_name TEXT,
 general_membership TEXT NOT NULL DEFAULT 'unknown' CHECK(general_membership IN ('unknown','requested','joined','left')),
 vip_membership TEXT NOT NULL DEFAULT 'unknown' CHECK(vip_membership IN ('unknown','requested','joined','left','not_member')),
 reachability TEXT NOT NULL DEFAULT 'unknown' CHECK(reachability IN ('unknown','temporary','eligible','blocked')),
 consent_state TEXT NOT NULL DEFAULT 'unknown' CHECK(consent_state IN ('unknown','granted','withdrawn')),
 consent_source TEXT,
 consent_at INTEGER,
 last_private_inbound_at INTEGER,
 membership_updated_at INTEGER,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,campaign_id,id),
 UNIQUE(customer_id,assistant_id,campaign_id,telegram_user_id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_growth_contacts_audience ON growth_contacts(customer_id,assistant_id,campaign_id,consent_state,reachability,vip_membership,id);
CREATE TABLE IF NOT EXISTS growth_join_requests (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 contact_id TEXT NOT NULL,
 telegram_update_id TEXT NOT NULL,
 chat_id TEXT NOT NULL,
 temporary_chat_id TEXT NOT NULL,
 requested_at INTEGER NOT NULL,
 welcome_status TEXT NOT NULL DEFAULT 'pending' CHECK(welcome_status IN ('pending','processing','sent','failed','unknown','expired','skipped')),
 approval_status TEXT NOT NULL DEFAULT 'pending' CHECK(approval_status IN ('pending','processing','approved','failed','unknown','denied')),
 welcome_message_id TEXT,
 claimed_at INTEGER,
 retry_at INTEGER,
 last_error TEXT,
 UNIQUE(customer_id,assistant_id,telegram_update_id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id,contact_id) REFERENCES growth_contacts(customer_id,assistant_id,campaign_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_growth_join_recovery ON growth_join_requests(retry_at) WHERE approval_status IN ('pending','processing','unknown');
CREATE TABLE IF NOT EXISTS growth_vip_entitlements (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 contact_id TEXT NOT NULL,
 approval_id TEXT NOT NULL REFERENCES human_approval_requests(id),
 method TEXT NOT NULL CHECK(method IN ('partner_signup','retag','verified_purchase','custom')),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','granted','rejected','revoked','expired')),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,approval_id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id,contact_id) REFERENCES growth_contacts(customer_id,assistant_id,campaign_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_growth_entitlement_contact ON growth_vip_entitlements(customer_id,assistant_id,campaign_id,contact_id,status);
CREATE TABLE IF NOT EXISTS growth_steps (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 sequence_key TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>0),
 step_number INTEGER NOT NULL CHECK(step_number>=0),
 delay_seconds INTEGER NOT NULL CHECK(delay_seconds>=0),
 content_id TEXT NOT NULL,
 audience TEXT NOT NULL CHECK(audience IN ('all','non_vip','vip')),
 UNIQUE(customer_id,assistant_id,campaign_id,sequence_key,version,step_number),
 FOREIGN KEY(customer_id,assistant_id,campaign_id,content_id) REFERENCES growth_content(customer_id,assistant_id,campaign_id,id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS growth_enrollments (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 contact_id TEXT NOT NULL,
 sequence_key TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>0),
 next_step INTEGER NOT NULL DEFAULT 0 CHECK(next_step>=0),
 next_due_at INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'paused' CHECK(status IN ('active','paused','completed','converted','cancelled')),
 UNIQUE(customer_id,assistant_id,campaign_id,contact_id,sequence_key,version),
 FOREIGN KEY(customer_id,assistant_id,campaign_id,contact_id) REFERENCES growth_contacts(customer_id,assistant_id,campaign_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_growth_enrollments_due ON growth_enrollments(next_due_at,id) WHERE status='active';
CREATE TABLE IF NOT EXISTS growth_broadcasts (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 content_id TEXT NOT NULL,
 audience TEXT NOT NULL CHECK(audience IN ('all','non_vip','vip')),
 due_at INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','scheduled','processing','completed','paused','cancelled')),
 recipient_cursor TEXT,
 created_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,campaign_id,id),
 FOREIGN KEY(customer_id,assistant_id,campaign_id,content_id) REFERENCES growth_content(customer_id,assistant_id,campaign_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_growth_broadcasts_due ON growth_broadcasts(due_at,id) WHERE status IN ('scheduled','processing');
CREATE TABLE IF NOT EXISTS growth_deliveries (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 campaign_id TEXT NOT NULL,
 contact_id TEXT NOT NULL,
 content_id TEXT NOT NULL,
 idempotency_key TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','processing','sent','failed','suppressed','unknown')),
 due_at INTEGER NOT NULL,
 claimed_at INTEGER,
 attempts INTEGER NOT NULL DEFAULT 0,
 telegram_message_id TEXT,
 last_error TEXT,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(customer_id,assistant_id,idempotency_key),
 FOREIGN KEY(customer_id,assistant_id,campaign_id,contact_id) REFERENCES growth_contacts(customer_id,assistant_id,campaign_id,id) ON DELETE CASCADE,
 FOREIGN KEY(customer_id,assistant_id,campaign_id,content_id) REFERENCES growth_content(customer_id,assistant_id,campaign_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_growth_deliveries_due ON growth_deliveries(due_at,id) WHERE status='scheduled';

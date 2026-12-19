-- Draft configuration and verified bot identity. No existing transport altered.
CREATE TABLE IF NOT EXISTS growth_campaign_settings (
 campaign_id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL,
 assistant_id TEXT NOT NULL,
 verified_bot_id TEXT,
 verified_bot_username TEXT,
 verified_at INTEGER,
 welcome_content_id TEXT,
 welcome_mode TEXT NOT NULL DEFAULT 'deep_link' CHECK(welcome_mode IN ('reply','callback','deep_link')),
 welcome_action_keys_json TEXT NOT NULL DEFAULT '[]',
 fallback_text TEXT NOT NULL DEFAULT '',
 updated_at INTEGER NOT NULL,
 FOREIGN KEY(customer_id,assistant_id,campaign_id) REFERENCES growth_campaigns(customer_id,assistant_id,id) ON DELETE CASCADE,
 FOREIGN KEY(customer_id,assistant_id,campaign_id,welcome_content_id) REFERENCES growth_content(customer_id,assistant_id,campaign_id,id)
);
CREATE INDEX IF NOT EXISTS idx_growth_settings_assistant ON growth_campaign_settings(customer_id,assistant_id,verified_bot_id);
-- Only one active acquisition funnel for the same channel on a bot.
CREATE UNIQUE INDEX IF NOT EXISTS idx_growth_active_general ON growth_campaigns(customer_id,assistant_id,general_chat_id) WHERE status='active';
CREATE UNIQUE INDEX IF NOT EXISTS idx_growth_active_vip ON growth_campaigns(customer_id,assistant_id,vip_chat_id) WHERE status='active';

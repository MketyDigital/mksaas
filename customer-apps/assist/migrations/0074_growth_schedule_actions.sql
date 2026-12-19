-- Immutable scheduled message interaction choices. Old schedules remain button-free.
ALTER TABLE growth_steps ADD COLUMN action_mode TEXT NOT NULL DEFAULT 'callback' CHECK(action_mode IN ('callback','deep_link'));
ALTER TABLE growth_steps ADD COLUMN action_keys_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE growth_broadcasts ADD COLUMN action_mode TEXT NOT NULL DEFAULT 'callback' CHECK(action_mode IN ('callback','deep_link'));
ALTER TABLE growth_broadcasts ADD COLUMN action_keys_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE growth_deliveries ADD COLUMN action_mode TEXT NOT NULL DEFAULT 'callback' CHECK(action_mode IN ('callback','deep_link'));
ALTER TABLE growth_deliveries ADD COLUMN action_keys_json TEXT NOT NULL DEFAULT '[]';

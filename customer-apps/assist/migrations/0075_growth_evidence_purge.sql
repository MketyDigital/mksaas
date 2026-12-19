-- Explicit owner-directed removal of sensitive evidence. Decisions and entitlement survive.
ALTER TABLE growth_vip_applications ADD COLUMN evidence_purge_requested_at INTEGER;
ALTER TABLE growth_vip_applications ADD COLUMN evidence_purged_at INTEGER;
ALTER TABLE growth_vip_applications ADD COLUMN evidence_purge_actor_id TEXT REFERENCES users(id) ON DELETE SET NULL;

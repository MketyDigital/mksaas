-- Optional customer-facing copy per VIP qualification method. Existing methods
-- retain their exact default wording and verification requirements.
ALTER TABLE growth_vip_methods ADD COLUMN customer_messages_json TEXT;

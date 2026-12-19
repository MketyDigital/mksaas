-- Cover bounded contact browsing and broadcast expansion by campaign and cursor.
CREATE INDEX IF NOT EXISTS idx_growth_contacts_cursor ON growth_contacts(customer_id,assistant_id,campaign_id,id);
CREATE INDEX IF NOT EXISTS idx_growth_delivery_summary ON growth_deliveries(customer_id,assistant_id,campaign_id,created_at DESC,id);

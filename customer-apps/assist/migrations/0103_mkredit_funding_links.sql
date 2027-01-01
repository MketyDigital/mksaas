-- Exact-value Ops-issued top-up links. Do not change the existing settlement trigger.
CREATE TABLE mkredit_funding_links (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
 operator_id TEXT NOT NULL,
 amount_minor INTEGER NOT NULL CHECK(amount_minor BETWEEN 100 AND 10000000),
 method TEXT NOT NULL CHECK(method IN ('any','nowpayments','flutterwave','kora')),
 valid_hours INTEGER NOT NULL CHECK(valid_hours BETWEEN 1 AND 168),
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL CHECK(expires_at=created_at+valid_hours*3600),
 revoked_at INTEGER
);
CREATE INDEX mkredit_funding_links_history ON mkredit_funding_links(customer_id,created_at DESC,id);
ALTER TABLE payment_checkouts ADD COLUMN funding_link_id TEXT REFERENCES mkredit_funding_links(id);
ALTER TABLE payment_checkouts ADD COLUMN funding_checkout_json TEXT;
CREATE INDEX mkredit_funding_link_checkouts ON payment_checkouts(funding_link_id,status,created_at DESC) WHERE funding_link_id IS NOT NULL;
CREATE UNIQUE INDEX mkredit_funding_one_pending ON payment_checkouts(funding_link_id) WHERE funding_link_id IS NOT NULL AND status='pending';
CREATE TRIGGER mkredit_funding_link_immutable BEFORE UPDATE ON mkredit_funding_links
WHEN NEW.id<>OLD.id OR NEW.customer_id<>OLD.customer_id OR NEW.operator_id<>OLD.operator_id OR NEW.amount_minor<>OLD.amount_minor OR NEW.method<>OLD.method OR NEW.valid_hours<>OLD.valid_hours OR NEW.created_at<>OLD.created_at OR NEW.expires_at<>OLD.expires_at OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NOT OLD.revoked_at)
BEGIN SELECT RAISE(ABORT,'funding_link_immutable'); END;
CREATE TRIGGER mkredit_funding_checkout_guard BEFORE INSERT ON payment_checkouts
WHEN NEW.funding_link_id IS NOT NULL
BEGIN
 SELECT RAISE(ABORT,'funding_link_invalid') WHERE NEW.analytics_payment_link_id IS NOT NULL OR NEW.status<>'pending' OR NEW.purchase_type<>'topup' OR NEW.canonical_currency<>'USD' OR NOT EXISTS(
 SELECT 1 FROM mkredit_funding_links l WHERE l.id=NEW.funding_link_id AND l.customer_id=NEW.customer_id AND l.revoked_at IS NULL AND l.expires_at>unixepoch()
 AND l.amount_minor=NEW.canonical_amount_minor AND NEW.credits=l.amount_minor*100000 AND NEW.provider IN ('nowpayments','flutterwave','kora') AND (l.method='any' OR l.method=NEW.provider))
 OR EXISTS(SELECT 1 FROM payment_checkouts p WHERE p.funding_link_id=NEW.funding_link_id AND p.status IN ('pending','paid'));
END;
CREATE TRIGGER mkredit_funding_checkout_identity BEFORE UPDATE OF funding_link_id,customer_id,credits,canonical_amount_minor,canonical_currency,purchase_type,provider,analytics_payment_link_id ON payment_checkouts
WHEN (OLD.funding_link_id IS NOT NULL OR NEW.funding_link_id IS NOT NULL) AND (NEW.funding_link_id IS NOT OLD.funding_link_id OR NEW.customer_id<>OLD.customer_id OR NEW.credits<>OLD.credits OR NEW.canonical_amount_minor<>OLD.canonical_amount_minor OR NEW.canonical_currency<>OLD.canonical_currency OR NEW.purchase_type<>OLD.purchase_type OR NEW.provider<>OLD.provider OR NEW.analytics_payment_link_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'funding_checkout_immutable'); END;
CREATE TRIGGER mkredit_funding_checkout_clear_payload AFTER UPDATE OF status ON payment_checkouts
WHEN NEW.funding_link_id IS NOT NULL AND NEW.status<>'pending' AND NEW.funding_checkout_json IS NOT NULL
BEGIN UPDATE payment_checkouts SET funding_checkout_json=NULL WHERE id=NEW.id; END;

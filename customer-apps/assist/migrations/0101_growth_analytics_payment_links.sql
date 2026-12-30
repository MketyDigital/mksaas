-- Workspace-bound, exact USD offers; settlement reuses the verified checkout ledger.
CREATE TABLE growth_analytics_payment_links (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
 operator_id TEXT NOT NULL,
 period TEXT NOT NULL,
 events INTEGER NOT NULL CHECK(events BETWEEN 1 AND 1000000000),
 amount_minor INTEGER NOT NULL CHECK(amount_minor BETWEEN 1 AND 10000000),
 atoms INTEGER NOT NULL CHECK(atoms=amount_minor*100000),
 method TEXT NOT NULL CHECK(method IN ('any','mkredit','nowpayments','flutterwave','kora')),
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
 revoked_at INTEGER,
 paid_at INTEGER,
 paid_method TEXT CHECK(paid_method IN ('mkredit','nowpayments','flutterwave','kora')),
 paid_checkout_id TEXT UNIQUE,
 CHECK((paid_at IS NULL AND paid_method IS NULL AND paid_checkout_id IS NULL) OR (paid_at IS NOT NULL AND paid_method IS NOT NULL AND ((paid_method='mkredit' AND paid_checkout_id IS NULL) OR (paid_method<>'mkredit' AND paid_checkout_id IS NOT NULL))))
);
CREATE INDEX growth_analytics_payment_links_history ON growth_analytics_payment_links(customer_id,created_at DESC,id);
ALTER TABLE payment_checkouts ADD COLUMN analytics_payment_link_id TEXT REFERENCES growth_analytics_payment_links(id);
ALTER TABLE payment_checkouts ADD COLUMN analytics_checkout_json TEXT;
CREATE INDEX growth_analytics_link_checkout ON payment_checkouts(analytics_payment_link_id,created_at DESC) WHERE analytics_payment_link_id IS NOT NULL;
CREATE UNIQUE INDEX growth_analytics_one_pending_checkout ON payment_checkouts(analytics_payment_link_id) WHERE analytics_payment_link_id IS NOT NULL AND status='pending';
CREATE TRIGGER growth_analytics_payment_link_immutable BEFORE UPDATE ON growth_analytics_payment_links
WHEN NEW.id<>OLD.id OR NEW.customer_id<>OLD.customer_id OR NEW.operator_id<>OLD.operator_id OR NEW.period<>OLD.period OR NEW.events<>OLD.events OR NEW.amount_minor<>OLD.amount_minor OR NEW.atoms<>OLD.atoms OR NEW.method<>OLD.method OR NEW.created_at<>OLD.created_at OR NEW.expires_at<>OLD.expires_at
 OR (OLD.paid_at IS NOT NULL AND (NEW.paid_at IS NOT OLD.paid_at OR NEW.paid_method IS NOT OLD.paid_method OR NEW.paid_checkout_id IS NOT OLD.paid_checkout_id OR NEW.revoked_at IS NOT OLD.revoked_at))
 OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NOT OLD.revoked_at)
BEGIN SELECT RAISE(ABORT,'analytics_payment_link_immutable'); END;
CREATE TRIGGER growth_analytics_payment_link_guard BEFORE UPDATE OF paid_at ON growth_analytics_payment_links
WHEN OLD.paid_at IS NULL AND NEW.paid_at IS NOT NULL
BEGIN
 SELECT RAISE(ABORT,'analytics_payment_link_unavailable') WHERE OLD.revoked_at IS NOT NULL OR NEW.period<>strftime('%Y-%m','now')
 OR (OLD.method<>'any' AND OLD.method<>NEW.paid_method) OR NOT EXISTS(
 SELECT 1 FROM feature_policy f JOIN customers c ON c.id=f.customer_id AND c.status='active'
 WHERE f.customer_id=OLD.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1);
 SELECT RAISE(ABORT,'analytics_payment_link_unavailable') WHERE NEW.paid_method='mkredit' AND (OLD.expires_at<=unixepoch() OR NOT EXISTS(SELECT 1 FROM feature_policy WHERE customer_id=OLD.customer_id AND growth_analytics_wallet_enabled=1)
 OR EXISTS(SELECT 1 FROM payment_checkouts WHERE analytics_payment_link_id=OLD.id AND status='pending'));
 SELECT RAISE(ABORT,'analytics_payment_link_unavailable') WHERE NEW.paid_method<>'mkredit' AND NOT EXISTS(
 SELECT 1 FROM payment_checkouts p WHERE p.id=NEW.paid_checkout_id AND p.analytics_payment_link_id=OLD.id AND p.customer_id=OLD.customer_id AND p.status='paid' AND p.provider=NEW.paid_method
 AND p.created_at<OLD.expires_at AND p.canonical_amount_minor=OLD.amount_minor AND p.canonical_currency='USD' AND p.credits=OLD.atoms AND p.purchase_type='topup' AND COALESCE(p.provider_payment_status,'')<>'partially_paid');
 SELECT RAISE(ABORT,'analytics_insufficient_balance') WHERE NOT EXISTS(SELECT 1 FROM credit_accounts WHERE customer_id=OLD.customer_id AND balance>=OLD.atoms);
END;
CREATE TRIGGER growth_analytics_payment_link_settle AFTER UPDATE OF paid_at ON growth_analytics_payment_links
WHEN OLD.paid_at IS NULL AND NEW.paid_at IS NOT NULL
BEGIN
 UPDATE credit_accounts SET balance=balance-NEW.atoms,lifetime_consumed=lifetime_consumed+NEW.atoms,updated_at=unixepoch() WHERE customer_id=NEW.customer_id;
 INSERT INTO growth_analytics_months(customer_id,period,extra) VALUES(NEW.customer_id,NEW.period,NEW.events)
 ON CONFLICT(customer_id,period) DO UPDATE SET extra=extra+excluded.extra;
 INSERT INTO credit_ledger(id,customer_id,delta,kind,reference_id,balance_after,metadata_json,created_at)
 SELECT 'analytics_link_'||NEW.id,NEW.customer_id,-NEW.atoms,'analytics_allowance_purchase',NEW.id,balance,
 json_object('events',NEW.events,'period',NEW.period,'amountMinor',NEW.amount_minor,'currency','USD'),unixepoch()
 FROM credit_accounts WHERE customer_id=NEW.customer_id;
END;
-- Existing full payment settlement first funds exact MKredit. In the same
-- transaction, redeem an eligible linked offer; otherwise preserve funds as MKredit.
-- Allow a provider-verified late success to recover a previously failed checkout.
-- The status transition and this trigger run in the same D1 statement; the
-- pending/failed -> paid guard grants credits once, while paid rows stay terminal.
DROP TRIGGER IF EXISTS trg_payment_checkout_grant_credits;
CREATE TRIGGER trg_payment_checkout_grant_credits
AFTER UPDATE OF status ON payment_checkouts
WHEN OLD.status IN ('pending','failed') AND NEW.status='paid'
BEGIN
  UPDATE credit_accounts
  SET balance=balance+NEW.credits,
      lifetime_granted=lifetime_granted+NEW.credits,
      updated_at=unixepoch()
  WHERE customer_id=NEW.customer_id;

  UPDATE customers
  SET billing_status=iif(NEW.purchase_type='plan','current',billing_status),
      grace_until=iif(NEW.purchase_type='plan',NULL,grace_until),
      updated_at=unixepoch()
  WHERE id=NEW.customer_id;

  INSERT INTO credit_ledger
  (id,customer_id,assistant_id,delta,kind,reference_id,balance_after,created_at)
  SELECT
    'led_' || lower(hex(randomblob(16))),
    NEW.customer_id,
    NULL,
    NEW.credits,
    iif(NEW.purchase_type='plan','plan_funding','topup'),
    NEW.id,
    balance,
    unixepoch()
  FROM credit_accounts
  WHERE customer_id=NEW.customer_id;
  UPDATE growth_analytics_payment_links
  SET paid_at=unixepoch(),paid_method=NEW.provider,paid_checkout_id=NEW.id
  WHERE id=NEW.analytics_payment_link_id AND customer_id=NEW.customer_id
    AND paid_at IS NULL AND revoked_at IS NULL AND period=strftime('%Y-%m','now')
    AND NEW.created_at<expires_at AND (method='any' OR method=NEW.provider)
    AND NEW.canonical_amount_minor=amount_minor AND NEW.canonical_currency='USD'
    AND NEW.credits=atoms AND NEW.purchase_type='topup' AND COALESCE(NEW.provider_payment_status,'')<>'partially_paid'
    AND EXISTS(SELECT 1 FROM feature_policy f JOIN customers c ON c.id=f.customer_id AND c.status='active' WHERE f.customer_id=NEW.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1)
    AND EXISTS(SELECT 1 FROM credit_accounts a WHERE a.customer_id=NEW.customer_id AND a.balance>=growth_analytics_payment_links.atoms);
END;

-- Retain only resumable pending checkout presentation payloads.
CREATE TRIGGER growth_analytics_checkout_clear_payload AFTER UPDATE OF status ON payment_checkouts
WHEN NEW.analytics_payment_link_id IS NOT NULL AND NEW.status<>'pending' AND NEW.analytics_checkout_json IS NOT NULL
BEGIN UPDATE payment_checkouts SET analytics_checkout_json=NULL WHERE id=NEW.id; END;

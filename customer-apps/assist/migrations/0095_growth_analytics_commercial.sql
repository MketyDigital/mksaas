-- Commercial control is independent of Growth admission and inference.
ALTER TABLE feature_policy ADD COLUMN growth_analytics_paused INTEGER NOT NULL DEFAULT 0 CHECK(growth_analytics_paused IN (0,1));
ALTER TABLE feature_policy ADD COLUMN growth_analytics_monthly_limit INTEGER NOT NULL DEFAULT 0 CHECK(growth_analytics_monthly_limit BETWEEN 0 AND 1000000000);
ALTER TABLE feature_policy ADD COLUMN growth_analytics_price_minor INTEGER NOT NULL DEFAULT 500 CHECK(growth_analytics_price_minor BETWEEN 1 AND 1000000);
ALTER TABLE feature_policy ADD COLUMN growth_analytics_wallet_enabled INTEGER NOT NULL DEFAULT 0 CHECK(growth_analytics_wallet_enabled IN (0,1));
ALTER TABLE feature_policy ADD COLUMN growth_analytics_source_limit INTEGER NOT NULL DEFAULT 0 CHECK(growth_analytics_source_limit BETWEEN 0 AND 50);
CREATE TABLE growth_analytics_months (
 customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
 period TEXT NOT NULL,
 used INTEGER NOT NULL DEFAULT 0 CHECK(used BETWEEN 0 AND 9007199254740991),
 manual_used INTEGER NOT NULL DEFAULT 0 CHECK(manual_used>=0 AND manual_used<=used),
 extra INTEGER NOT NULL DEFAULT 0 CHECK(extra BETWEEN -1000000000 AND 9007199254740991),
 PRIMARY KEY(customer_id,period)
) WITHOUT ROWID;
-- Store the admission month, not historical event date. Delayed events do not debit past months.
-- BEFORE gates do not write. AFTER counts only a successfully inserted, deduplicated event.
CREATE TRIGGER growth_analytics_observation_quota BEFORE INSERT ON growth_analytics_observations
WHEN NOT EXISTS (
 SELECT 1 FROM feature_policy f JOIN customers c ON c.id=f.customer_id AND c.status='active'
 LEFT JOIN growth_analytics_months m ON m.customer_id=f.customer_id AND m.period=strftime('%Y-%m','now')
 WHERE f.customer_id=NEW.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1
 AND f.growth_analytics_paused=0 AND COALESCE(m.used,0)<f.growth_analytics_monthly_limit+COALESCE(m.extra,0)
)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER growth_analytics_observation_meter AFTER INSERT ON growth_analytics_observations
BEGIN
 INSERT INTO growth_analytics_months(customer_id,period,used) VALUES(NEW.customer_id,strftime('%Y-%m','now'),1)
 ON CONFLICT(customer_id,period) DO UPDATE SET used=used+1;
END;
-- UPSERT first attempts INSERT, then UPDATE on conflict. Guard both paths; meter only the successful transition.
CREATE TRIGGER growth_analytics_link_day_insert_guard BEFORE INSERT ON growth_analytics_link_days
WHEN NEW.visits<>1 OR NOT EXISTS (
 SELECT 1 FROM growth_analytics_links l JOIN feature_policy f ON f.customer_id=l.customer_id
 JOIN customers c ON c.id=f.customer_id AND c.status='active'
 LEFT JOIN growth_analytics_months m ON m.customer_id=f.customer_id AND m.period=strftime('%Y-%m','now')
 WHERE l.id=NEW.link_id AND l.capture_enabled=1 AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1
 AND f.growth_analytics_paused=0 AND (l.is_default=1 OR f.growth_analytics_source_limit>0)
 AND COALESCE(m.used,0)<f.growth_analytics_monthly_limit+COALESCE(m.extra,0)
)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER growth_analytics_link_day_update_guard BEFORE UPDATE ON growth_analytics_link_days
WHEN NEW.link_id<>OLD.link_id OR NEW.day<>OLD.day OR NEW.visits<>OLD.visits+1 OR NOT EXISTS (
 SELECT 1 FROM growth_analytics_links l JOIN feature_policy f ON f.customer_id=l.customer_id
 JOIN customers c ON c.id=f.customer_id AND c.status='active'
 LEFT JOIN growth_analytics_months m ON m.customer_id=f.customer_id AND m.period=strftime('%Y-%m','now')
 WHERE l.id=NEW.link_id AND l.capture_enabled=1 AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1 AND f.telegram_enabled=1
 AND f.growth_analytics_paused=0 AND (l.is_default=1 OR f.growth_analytics_source_limit>0)
 AND COALESCE(m.used,0)<f.growth_analytics_monthly_limit+COALESCE(m.extra,0)
)
BEGIN SELECT RAISE(IGNORE); END;
CREATE TRIGGER growth_analytics_link_day_insert_meter AFTER INSERT ON growth_analytics_link_days
BEGIN INSERT INTO growth_analytics_months(customer_id,period,used)
 SELECT customer_id,strftime('%Y-%m','now'),1 FROM growth_analytics_links WHERE id=NEW.link_id
 ON CONFLICT(customer_id,period) DO UPDATE SET used=used+1; END;
CREATE TRIGGER growth_analytics_link_day_update_meter AFTER UPDATE OF visits ON growth_analytics_link_days
BEGIN INSERT INTO growth_analytics_months(customer_id,period,used)
 SELECT customer_id,strftime('%Y-%m','now'),1 FROM growth_analytics_links WHERE id=NEW.link_id
 ON CONFLICT(customer_id,period) DO UPDATE SET used=used+1; END;
CREATE TRIGGER growth_analytics_named_limit_disabled AFTER UPDATE OF growth_analytics_source_limit ON feature_policy
WHEN OLD.growth_analytics_source_limit>0 AND NEW.growth_analytics_source_limit=0
BEGIN
 UPDATE growth_analytics_links SET capture_enabled=0,updated_at=unixepoch() WHERE customer_id=NEW.customer_id AND is_default=0 AND capture_enabled=1;
END;
CREATE TABLE growth_analytics_allowance_requests (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
 owner_id TEXT NOT NULL,
 period TEXT NOT NULL,
 events INTEGER NOT NULL CHECK(events BETWEEN 100000 AND 100000000 AND events%100000=0),
 status TEXT NOT NULL DEFAULT 'requested' CHECK(status IN ('requested','quoted','declined','purchased')),
 created_at INTEGER NOT NULL,
 decided_at INTEGER,
 operator_id TEXT,
 note TEXT NOT NULL DEFAULT '',
 UNIQUE(customer_id,owner_id,id)
);
CREATE INDEX growth_analytics_requests_history ON growth_analytics_allowance_requests(customer_id,created_at DESC,id);
CREATE UNIQUE INDEX growth_analytics_request_one_pending ON growth_analytics_allowance_requests(customer_id,period) WHERE status='requested';
CREATE TABLE growth_analytics_quotes (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
 owner_id TEXT NOT NULL,
 period TEXT NOT NULL,
 events INTEGER NOT NULL CHECK(events BETWEEN 100000 AND 100000000 AND events%100000=0),
 rate_minor INTEGER NOT NULL CHECK(rate_minor BETWEEN 1 AND 1000000),
 request_id TEXT UNIQUE REFERENCES growth_analytics_allowance_requests(id),
 amount_minor INTEGER NOT NULL CHECK(amount_minor>0 AND (request_id IS NOT NULL OR amount_minor*1000000=rate_minor*events)),
 atoms INTEGER NOT NULL CHECK(atoms=amount_minor*100000),
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 purchased_at INTEGER,
 balance_after INTEGER
);
CREATE INDEX growth_analytics_quote_history ON growth_analytics_quotes(customer_id,created_at DESC);
CREATE INDEX growth_analytics_quote_expiry ON growth_analytics_quotes(expires_at) WHERE purchased_at IS NULL;
-- A quote transitions once. Trigger runs in the same atomic SQLite statement as confirmation.
CREATE TRIGGER growth_analytics_purchase_guard BEFORE UPDATE OF purchased_at ON growth_analytics_quotes
WHEN NEW.purchased_at IS NOT NULL AND OLD.purchased_at IS NULL
BEGIN
 SELECT RAISE(ABORT,'analytics_quote_invalid') WHERE NEW.expires_at<=unixepoch() OR NEW.period<>strftime('%Y-%m','now')
  OR NEW.id<>OLD.id OR NEW.customer_id<>OLD.customer_id OR NEW.owner_id<>OLD.owner_id
  OR NEW.period<>OLD.period OR NEW.events<>OLD.events OR NEW.rate_minor<>OLD.rate_minor
  OR NEW.amount_minor<>OLD.amount_minor OR NEW.atoms<>OLD.atoms OR NEW.expires_at<>OLD.expires_at
  OR NEW.request_id IS NOT OLD.request_id;
 SELECT RAISE(ABORT,'analytics_purchase_not_allowed') WHERE NOT EXISTS (
  SELECT 1 FROM feature_policy f JOIN customers c ON c.id=f.customer_id AND c.status='active'
  WHERE f.customer_id=OLD.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1
   AND f.growth_analytics_wallet_enabled=1 AND f.telegram_enabled=1 AND (OLD.request_id IS NOT NULL OR f.growth_analytics_price_minor=OLD.rate_minor)
 );
 SELECT RAISE(ABORT,'analytics_purchase_not_allowed') WHERE OLD.request_id IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM growth_analytics_allowance_requests r WHERE r.id=OLD.request_id AND r.customer_id=OLD.customer_id AND r.owner_id=OLD.owner_id AND r.period=OLD.period AND r.events=OLD.events AND r.status='quoted'
 );
 SELECT RAISE(ABORT,'analytics_insufficient_balance') WHERE NOT EXISTS (SELECT 1 FROM credit_accounts WHERE customer_id=OLD.customer_id AND balance>=OLD.atoms);
END;
CREATE TRIGGER growth_analytics_purchase_settle AFTER UPDATE OF purchased_at ON growth_analytics_quotes
WHEN OLD.purchased_at IS NULL AND NEW.purchased_at IS NOT NULL
BEGIN
 UPDATE credit_accounts SET balance=balance-NEW.atoms,lifetime_consumed=lifetime_consumed+NEW.atoms,updated_at=unixepoch()
 WHERE customer_id=NEW.customer_id;
 INSERT INTO growth_analytics_months(customer_id,period,extra) VALUES(NEW.customer_id,NEW.period,NEW.events)
 ON CONFLICT(customer_id,period) DO UPDATE SET extra=extra+excluded.extra;
 INSERT INTO credit_ledger(id,customer_id,delta,kind,reference_id,balance_after,metadata_json,created_at)
 SELECT 'analytics_'||NEW.id,NEW.customer_id,-NEW.atoms,'analytics_allowance_purchase',NEW.id,balance,
 json_object('events',NEW.events,'period',NEW.period,'amountMinor',NEW.amount_minor,'currency','USD'),unixepoch()
 FROM credit_accounts WHERE customer_id=NEW.customer_id;
 UPDATE growth_analytics_allowance_requests SET status='purchased' WHERE id=NEW.request_id AND customer_id=NEW.customer_id AND status='quoted';
 UPDATE growth_analytics_quotes SET balance_after=(SELECT balance FROM credit_accounts WHERE customer_id=NEW.customer_id) WHERE id=NEW.id;
END;
CREATE TRIGGER growth_analytics_purchase_immutable BEFORE UPDATE ON growth_analytics_quotes
WHEN OLD.purchased_at IS NOT NULL AND (
 NEW.purchased_at IS NOT OLD.purchased_at OR NEW.id<>OLD.id OR NEW.customer_id<>OLD.customer_id
 OR NEW.owner_id<>OLD.owner_id OR NEW.period<>OLD.period OR NEW.events<>OLD.events OR NEW.atoms<>OLD.atoms
 OR NEW.request_id IS NOT OLD.request_id OR NEW.rate_minor<>OLD.rate_minor OR NEW.amount_minor<>OLD.amount_minor OR NEW.created_at<>OLD.created_at OR NEW.expires_at<>OLD.expires_at
)
BEGIN SELECT RAISE(ABORT,'analytics_purchase_immutable'); END;
-- Signed allowance and positive-only usage adjustments are operator-only, never wallet debits/refunds.
CREATE TABLE growth_analytics_grants (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
 period TEXT NOT NULL,
 adjustment_kind TEXT NOT NULL DEFAULT 'allowance' CHECK(adjustment_kind IN ('allowance','usage')),
 events INTEGER NOT NULL CHECK(events BETWEEN -1000000000 AND 1000000000 AND events<>0 AND (adjustment_kind='allowance' OR events>0)),
 operator_id TEXT NOT NULL,
 reason TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 allowance_before INTEGER,
 allowance_after INTEGER,
 used_before INTEGER,
 used_after INTEGER
);
CREATE INDEX growth_analytics_grants_history ON growth_analytics_grants(customer_id,created_at DESC,id);
CREATE TRIGGER growth_analytics_grant_guard BEFORE INSERT ON growth_analytics_grants
WHEN NEW.adjustment_kind='allowance' AND NEW.events<0 AND NOT EXISTS (
 SELECT 1 FROM feature_policy f LEFT JOIN growth_analytics_months m ON m.customer_id=f.customer_id AND m.period=NEW.period
 WHERE f.customer_id=NEW.customer_id AND f.growth_analytics_monthly_limit+COALESCE(m.extra,0)+NEW.events>=COALESCE(m.used,0)
)
BEGIN SELECT RAISE(ABORT,'analytics_adjustment_exceeds_unused'); END;
-- Capture both balances in the same transaction. No fabricated analytics observations.
CREATE TRIGGER growth_analytics_grant_apply AFTER INSERT ON growth_analytics_grants
BEGIN
 UPDATE growth_analytics_grants SET
 allowance_before=(SELECT MAX(0,f.growth_analytics_monthly_limit+COALESCE(m.extra,0)) FROM feature_policy f LEFT JOIN growth_analytics_months m ON m.customer_id=f.customer_id AND m.period=NEW.period WHERE f.customer_id=NEW.customer_id),
 allowance_after=(SELECT MAX(0,f.growth_analytics_monthly_limit+COALESCE(m.extra,0)+iif(NEW.adjustment_kind='allowance',NEW.events,0)) FROM feature_policy f LEFT JOIN growth_analytics_months m ON m.customer_id=f.customer_id AND m.period=NEW.period WHERE f.customer_id=NEW.customer_id),
 used_before=COALESCE((SELECT used FROM growth_analytics_months WHERE customer_id=NEW.customer_id AND period=NEW.period),0),
 used_after=COALESCE((SELECT used FROM growth_analytics_months WHERE customer_id=NEW.customer_id AND period=NEW.period),0)+iif(NEW.adjustment_kind='usage',NEW.events,0)
 WHERE id=NEW.id;
 INSERT INTO growth_analytics_months(customer_id,period,extra,used,manual_used)
 VALUES(NEW.customer_id,NEW.period,iif(NEW.adjustment_kind='allowance',NEW.events,0),iif(NEW.adjustment_kind='usage',NEW.events,0),iif(NEW.adjustment_kind='usage',NEW.events,0))
 ON CONFLICT(customer_id,period) DO UPDATE SET extra=extra+excluded.extra,used=used+excluded.used,manual_used=manual_used+excluded.manual_used;
END;


-- Threshold state is maintained only on a threshold crossing or an allowance change.
-- Normal accepted events incur no additional notice writes, and no per-event log.
ALTER TABLE growth_analytics_months ADD COLUMN notice_level INTEGER NOT NULL DEFAULT 0 CHECK(notice_level IN (0,80,95,100));
ALTER TABLE growth_analytics_months ADD COLUMN next_notice_at INTEGER NOT NULL DEFAULT 0 CHECK(next_notice_at>=0);
CREATE TABLE growth_analytics_notices (
 id TEXT PRIMARY KEY,
 customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
 period TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('threshold_80','threshold_95','threshold_100','operator_pause','operator_resume')),
 used INTEGER NOT NULL DEFAULT 0,
 total INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','partial','failed','unknown','skipped')),
 recipient_count INTEGER NOT NULL DEFAULT 0,
 sent_count INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL,
 claimed_at INTEGER,
 completed_at INTEGER
);
CREATE INDEX growth_analytics_notices_pending ON growth_analytics_notices(created_at,id) WHERE status='pending';
CREATE INDEX growth_analytics_notices_sending ON growth_analytics_notices(claimed_at,id) WHERE status='sending';
CREATE INDEX growth_analytics_notices_customer ON growth_analytics_notices(customer_id,period,created_at DESC);
CREATE UNIQUE INDEX growth_analytics_notice_threshold_once ON growth_analytics_notices(customer_id,period,kind) WHERE kind IN ('threshold_80','threshold_95','threshold_100');

CREATE TRIGGER growth_analytics_notice_month_insert AFTER INSERT ON growth_analytics_months
BEGIN 
 INSERT OR IGNORE INTO growth_analytics_notices(id,customer_id,period,kind,used,total,created_at)
 SELECT lower(hex(randomblob(16))),customer_id,NEW.period,'threshold_'||level,NEW.used,total,unixepoch()
 FROM (SELECT f.customer_id,f.growth_analytics_monthly_limit+NEW.extra AS total,CASE WHEN f.growth_analytics_monthly_limit+NEW.extra<=0 THEN CASE WHEN NEW.used>0 THEN 100 ELSE 0 END
 WHEN NEW.used>=f.growth_analytics_monthly_limit+NEW.extra THEN 100 WHEN NEW.used*100>=(f.growth_analytics_monthly_limit+NEW.extra)*95 THEN 95 WHEN NEW.used*100>=(f.growth_analytics_monthly_limit+NEW.extra)*80 THEN 80 ELSE 0 END AS level
       FROM feature_policy f WHERE f.customer_id=NEW.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1)
 WHERE level>NEW.notice_level;
 UPDATE growth_analytics_months SET notice_level=MAX(notice_level,COALESCE((
   SELECT CASE WHEN f.growth_analytics_monthly_limit+NEW.extra<=0 THEN CASE WHEN NEW.used>0 THEN 100 ELSE 0 END
 WHEN NEW.used>=f.growth_analytics_monthly_limit+NEW.extra THEN 100 WHEN NEW.used*100>=(f.growth_analytics_monthly_limit+NEW.extra)*95 THEN 95 WHEN NEW.used*100>=(f.growth_analytics_monthly_limit+NEW.extra)*80 THEN 80 ELSE 0 END FROM feature_policy f WHERE f.customer_id=NEW.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1
 ),0)) WHERE customer_id=NEW.customer_id AND period=NEW.period;
 UPDATE growth_analytics_months SET next_notice_at=COALESCE((
  SELECT CASE WHEN f.growth_analytics_enabled=0 OR f.growth_campaigns_enabled=0 OR f.growth_analytics_monthly_limit+NEW.extra<=0 OR notice_level=100 THEN 9007199254740991
    WHEN notice_level=0 THEN ((f.growth_analytics_monthly_limit+NEW.extra)*80+99)/100
    WHEN notice_level=80 THEN ((f.growth_analytics_monthly_limit+NEW.extra)*95+99)/100
    ELSE f.growth_analytics_monthly_limit+NEW.extra END
  FROM feature_policy f WHERE f.customer_id=NEW.customer_id
 ),9007199254740991) WHERE customer_id=NEW.customer_id AND period=NEW.period;
 END;
CREATE TRIGGER growth_analytics_notice_month_change AFTER UPDATE OF used,extra ON growth_analytics_months
WHEN NEW.extra<>OLD.extra OR NEW.next_notice_at=0 OR (NEW.notice_level<100 AND NEW.used>=NEW.next_notice_at)
BEGIN 
 INSERT OR IGNORE INTO growth_analytics_notices(id,customer_id,period,kind,used,total,created_at)
 SELECT lower(hex(randomblob(16))),customer_id,NEW.period,'threshold_'||level,NEW.used,total,unixepoch()
 FROM (SELECT f.customer_id,f.growth_analytics_monthly_limit+NEW.extra AS total,CASE WHEN f.growth_analytics_monthly_limit+NEW.extra<=0 THEN CASE WHEN NEW.used>0 THEN 100 ELSE 0 END
 WHEN NEW.used>=f.growth_analytics_monthly_limit+NEW.extra THEN 100 WHEN NEW.used*100>=(f.growth_analytics_monthly_limit+NEW.extra)*95 THEN 95 WHEN NEW.used*100>=(f.growth_analytics_monthly_limit+NEW.extra)*80 THEN 80 ELSE 0 END AS level
       FROM feature_policy f WHERE f.customer_id=NEW.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1)
 WHERE level>NEW.notice_level;
 UPDATE growth_analytics_months SET notice_level=MAX(notice_level,COALESCE((
   SELECT CASE WHEN f.growth_analytics_monthly_limit+NEW.extra<=0 THEN CASE WHEN NEW.used>0 THEN 100 ELSE 0 END
 WHEN NEW.used>=f.growth_analytics_monthly_limit+NEW.extra THEN 100 WHEN NEW.used*100>=(f.growth_analytics_monthly_limit+NEW.extra)*95 THEN 95 WHEN NEW.used*100>=(f.growth_analytics_monthly_limit+NEW.extra)*80 THEN 80 ELSE 0 END FROM feature_policy f WHERE f.customer_id=NEW.customer_id AND f.growth_analytics_enabled=1 AND f.growth_campaigns_enabled=1
 ),0)) WHERE customer_id=NEW.customer_id AND period=NEW.period;
 UPDATE growth_analytics_months SET next_notice_at=COALESCE((
  SELECT CASE WHEN f.growth_analytics_enabled=0 OR f.growth_campaigns_enabled=0 OR f.growth_analytics_monthly_limit+NEW.extra<=0 OR notice_level=100 THEN 9007199254740991
    WHEN notice_level=0 THEN ((f.growth_analytics_monthly_limit+NEW.extra)*80+99)/100
    WHEN notice_level=80 THEN ((f.growth_analytics_monthly_limit+NEW.extra)*95+99)/100
    ELSE f.growth_analytics_monthly_limit+NEW.extra END
  FROM feature_policy f WHERE f.customer_id=NEW.customer_id
 ),9007199254740991) WHERE customer_id=NEW.customer_id AND period=NEW.period;
 END;
CREATE TRIGGER growth_analytics_notice_policy_change AFTER UPDATE OF growth_analytics_monthly_limit,growth_analytics_enabled,growth_campaigns_enabled ON feature_policy
WHEN NEW.growth_analytics_monthly_limit<>OLD.growth_analytics_monthly_limit OR NEW.growth_analytics_enabled<>OLD.growth_analytics_enabled OR NEW.growth_campaigns_enabled<>OLD.growth_campaigns_enabled
BEGIN
 UPDATE growth_analytics_months SET next_notice_at=0,extra=extra WHERE customer_id=NEW.customer_id AND period=strftime('%Y-%m','now');
END;
CREATE TRIGGER growth_analytics_notice_operator_pause AFTER UPDATE OF growth_analytics_paused ON feature_policy
WHEN NEW.growth_analytics_paused<>OLD.growth_analytics_paused AND NEW.growth_analytics_enabled=1
BEGIN
 INSERT INTO growth_analytics_notices(id,customer_id,period,kind,used,total,created_at)
 SELECT lower(hex(randomblob(16))),NEW.customer_id,strftime('%Y-%m','now'),
 CASE WHEN NEW.growth_analytics_paused=1 THEN 'operator_pause' ELSE 'operator_resume' END,
 COALESCE(m.used,0),NEW.growth_analytics_monthly_limit+COALESCE(m.extra,0),unixepoch()
 FROM (SELECT 1) LEFT JOIN growth_analytics_months m ON m.customer_id=NEW.customer_id AND m.period=strftime('%Y-%m','now');
END;

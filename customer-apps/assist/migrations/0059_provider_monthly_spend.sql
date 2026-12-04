-- Preserve the original append-only cost ledger. Maintain exact monthly
-- aggregates in the same transaction as each ledger mutation, including
-- provider retries and reconciliation, without a separate runtime D1 call.
CREATE TABLE provider_cost_monthly_totals (
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  month_start INTEGER NOT NULL,
  cost_micros INTEGER NOT NULL,
  event_count INTEGER NOT NULL CHECK(event_count>=0),
  PRIMARY KEY(customer_id,month_start)
) WITHOUT ROWID;

INSERT INTO provider_cost_monthly_totals(customer_id,month_start,cost_micros,event_count)
SELECT customer_id,CAST(strftime('%s',created_at,'unixepoch','start of month') AS INTEGER),
       SUM(cost_micros),COUNT(*)
FROM provider_cost_events GROUP BY customer_id,2;

CREATE TRIGGER provider_cost_monthly_insert AFTER INSERT ON provider_cost_events
BEGIN
  INSERT INTO provider_cost_monthly_totals(customer_id,month_start,cost_micros,event_count)
  VALUES(NEW.customer_id,CAST(strftime('%s',NEW.created_at,'unixepoch','start of month') AS INTEGER),NEW.cost_micros,1)
  ON CONFLICT(customer_id,month_start) DO UPDATE SET
    cost_micros=cost_micros+excluded.cost_micros,event_count=event_count+1;
END;

CREATE TRIGGER provider_cost_monthly_delete AFTER DELETE ON provider_cost_events
BEGIN
  UPDATE provider_cost_monthly_totals SET cost_micros=cost_micros-OLD.cost_micros,event_count=event_count-1
  WHERE customer_id=OLD.customer_id AND month_start=CAST(strftime('%s',OLD.created_at,'unixepoch','start of month') AS INTEGER);
  DELETE FROM provider_cost_monthly_totals WHERE customer_id=OLD.customer_id
    AND month_start=CAST(strftime('%s',OLD.created_at,'unixepoch','start of month') AS INTEGER) AND event_count=0;
END;

CREATE TRIGGER provider_cost_monthly_update AFTER UPDATE OF customer_id,created_at,cost_micros ON provider_cost_events
WHEN OLD.customer_id IS NOT NEW.customer_id OR OLD.created_at IS NOT NEW.created_at OR OLD.cost_micros IS NOT NEW.cost_micros
BEGIN
  UPDATE provider_cost_monthly_totals SET cost_micros=cost_micros-OLD.cost_micros,event_count=event_count-1
  WHERE customer_id=OLD.customer_id AND month_start=CAST(strftime('%s',OLD.created_at,'unixepoch','start of month') AS INTEGER);
  DELETE FROM provider_cost_monthly_totals WHERE customer_id=OLD.customer_id
    AND month_start=CAST(strftime('%s',OLD.created_at,'unixepoch','start of month') AS INTEGER) AND event_count=0;
  INSERT INTO provider_cost_monthly_totals(customer_id,month_start,cost_micros,event_count)
  VALUES(NEW.customer_id,CAST(strftime('%s',NEW.created_at,'unixepoch','start of month') AS INTEGER),NEW.cost_micros,1)
  ON CONFLICT(customer_id,month_start) DO UPDATE SET
    cost_micros=cost_micros+excluded.cost_micros,event_count=event_count+1;
END;

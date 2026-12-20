-- Limit the number of concurrently opted-in Growth assistants, not ordinary assistants or campaigns.
-- Default one; grandfather any existing enabled allocation without pausing it.
ALTER TABLE feature_policy ADD COLUMN max_growth_assistants INTEGER NOT NULL DEFAULT 1 CHECK(typeof(max_growth_assistants)='integer' AND max_growth_assistants>=1);
UPDATE feature_policy SET max_growth_assistants=MAX(1,(SELECT COUNT(*) FROM growth_assistant_policies p WHERE p.customer_id=feature_policy.customer_id AND p.enabled=1))
 WHERE growth_campaigns_enabled=1;
-- D1 serializes these writes. Check on the mutation, not on each message.
CREATE TRIGGER IF NOT EXISTS growth_limit_insert BEFORE INSERT ON growth_assistant_policies
WHEN NEW.enabled=1 AND NOT EXISTS(SELECT 1 FROM growth_assistant_policies p WHERE p.assistant_id=NEW.assistant_id AND p.customer_id=NEW.customer_id AND p.enabled=1)
 AND (SELECT COUNT(*) FROM growth_assistant_policies p WHERE p.customer_id=NEW.customer_id AND p.enabled=1)>=COALESCE((SELECT max_growth_assistants FROM feature_policy WHERE customer_id=NEW.customer_id),0)
BEGIN SELECT RAISE(ABORT,'growth_assistant_limit_reached'); END;
CREATE TRIGGER IF NOT EXISTS growth_limit_update BEFORE UPDATE OF enabled,customer_id,assistant_id ON growth_assistant_policies
WHEN NEW.enabled=1 AND (OLD.enabled<>1 OR OLD.customer_id<>NEW.customer_id OR OLD.assistant_id<>NEW.assistant_id)
 AND (SELECT COUNT(*) FROM growth_assistant_policies p WHERE p.customer_id=NEW.customer_id AND p.enabled=1 AND p.assistant_id<>OLD.assistant_id)>=COALESCE((SELECT max_growth_assistants FROM feature_policy WHERE customer_id=NEW.customer_id),0)
BEGIN SELECT RAISE(ABORT,'growth_assistant_limit_reached'); END;
-- Never choose an active assistant to disable automatically. Revoking the entitlement
-- retains the existing atomic disable-and-pause behavior in migration 0061.
CREATE TRIGGER IF NOT EXISTS growth_limit_reduce BEFORE UPDATE OF max_growth_assistants,growth_campaigns_enabled ON feature_policy
WHEN NEW.growth_campaigns_enabled=1 AND NEW.max_growth_assistants<(SELECT COUNT(*) FROM growth_assistant_policies p WHERE p.customer_id=NEW.customer_id AND p.enabled=1)
BEGIN SELECT RAISE(ABORT,'growth_assistant_limit_below_usage'); END;

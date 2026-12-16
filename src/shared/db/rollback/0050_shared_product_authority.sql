-- Development rollback. Once engagements exist, retain the additive schema
-- during application rollback and handle their migration separately.
DO $$
BEGIN
  LOCK TABLE saas_template.product_engagements IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM saas_template.product_engagements) THEN
    RAISE EXCEPTION 'Cannot roll back shared product authority with recorded engagements';
  END IF;
END
$$;

DROP TABLE saas_template.product_engagements;
ALTER TABLE saas_template.agents DROP COLUMN owner_product;

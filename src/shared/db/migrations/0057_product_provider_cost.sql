ALTER TABLE "saas_template"."product_contract_usage" ADD COLUMN "reserved_provider_cost_usd_micros" bigint;
--> statement-breakpoint
ALTER TABLE "saas_template"."product_contract_usage" ADD COLUMN "actual_provider_cost_usd_micros" bigint;

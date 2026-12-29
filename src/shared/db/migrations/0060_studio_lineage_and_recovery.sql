ALTER TABLE "saas_template"."studio_artifact_rights" ADD COLUMN "derived_reuse_policy_sha256" varchar(64);
--> statement-breakpoint
ALTER TABLE "saas_template"."product_contract_usage" ADD COLUMN "recovery_attempted_at" timestamp with time zone;

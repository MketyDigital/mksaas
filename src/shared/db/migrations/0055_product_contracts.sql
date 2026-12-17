CREATE TABLE "saas_template"."product_contract_funding" (
	"settlement_id" uuid PRIMARY KEY NOT NULL,
	"checkout_id" uuid NOT NULL,
	"contract_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	CONSTRAINT "product_contract_funding_amount_check" CHECK ("saas_template"."product_contract_funding"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "saas_template"."product_contract_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contract_id" uuid NOT NULL,
	"request_key" varchar(160) NOT NULL,
	"capability" varchar(40) NOT NULL,
	"reserved_minor" bigint NOT NULL,
	"actual_minor" bigint,
	"status" varchar(16) DEFAULT 'held' NOT NULL,
	CONSTRAINT "product_contract_usage_amount_check" CHECK ("saas_template"."product_contract_usage"."reserved_minor" > 0 and ("saas_template"."product_contract_usage"."actual_minor" is null or "saas_template"."product_contract_usage"."actual_minor" between 0 and "saas_template"."product_contract_usage"."reserved_minor"))
);
--> statement-breakpoint
CREATE TABLE "saas_template"."product_contracts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"engagement_id" uuid NOT NULL,
	"plan_version_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"terms" jsonb NOT NULL,
	"terms_sha256" varchar(64) NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"status" varchar(24) DEFAULT 'draft' NOT NULL,
	"created_by" text NOT NULL,
	"accepted_by" text,
	"accepted_at" timestamp with time zone,
	"provisioned_by" text,
	"provisioned_at" timestamp with time zone,
	"closed_by" text,
	"closed_at" timestamp with time zone,
	CONSTRAINT "product_contracts_term_check" CHECK ("saas_template"."product_contracts"."starts_at" < "saas_template"."product_contracts"."ends_at"),
	CONSTRAINT "product_contracts_hash_check" CHECK ("saas_template"."product_contracts"."terms_sha256" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "saas_template"."product_contract_funding" ADD CONSTRAINT "product_contract_funding_settlement_id_billing_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "saas_template"."billing_settlements"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."product_contract_funding" ADD CONSTRAINT "product_contract_funding_checkout_id_billing_checkouts_id_fk" FOREIGN KEY ("checkout_id") REFERENCES "saas_template"."billing_checkouts"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."product_contract_funding" ADD CONSTRAINT "product_contract_funding_contract_id_product_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "saas_template"."product_contracts"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."product_contract_usage" ADD CONSTRAINT "product_contract_usage_contract_id_product_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "saas_template"."product_contracts"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."product_contracts" ADD CONSTRAINT "product_contracts_engagement_id_product_engagements_id_fk" FOREIGN KEY ("engagement_id") REFERENCES "saas_template"."product_engagements"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."product_contracts" ADD CONSTRAINT "product_contracts_plan_version_id_billing_plan_versions_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "saas_template"."billing_plan_versions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "product_contract_funding_checkout_idx" ON "saas_template"."product_contract_funding" USING btree ("checkout_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "product_contract_usage_request_idx" ON "saas_template"."product_contract_usage" USING btree ("contract_id","request_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "product_contracts_version_idx" ON "saas_template"."product_contracts" USING btree ("engagement_id","version");
--> statement-breakpoint
CREATE UNIQUE INDEX "product_contracts_plan_version_idx" ON "saas_template"."product_contracts" USING btree ("plan_version_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "product_contracts_current_offer_idx" ON "saas_template"."product_contracts" USING btree ("engagement_id") WHERE "saas_template"."product_contracts"."status" in ('offered', 'accepted');
--> statement-breakpoint
CREATE UNIQUE INDEX "product_contracts_active_idx" ON "saas_template"."product_contracts" USING btree ("engagement_id") WHERE "saas_template"."product_contracts"."status" = 'active';

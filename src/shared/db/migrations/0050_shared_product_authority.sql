CREATE TABLE "saas_template"."product_engagements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_key" varchar(32) NOT NULL,
	"engagement_key" varchar(80) NOT NULL,
	"billing_plan_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_engagements_product_check" CHECK ("saas_template"."product_engagements"."product_key" IN ('enterprise-ai', 'studio')),
	CONSTRAINT "product_engagements_key_check" CHECK ("saas_template"."product_engagements"."engagement_key" ~ '^[a-z0-9][a-z0-9_-]{0,79}$')
);
--> statement-breakpoint
ALTER TABLE "saas_template"."agents" ADD COLUMN "owner_product" varchar(32) DEFAULT 'enterprise-ai' NOT NULL;
--> statement-breakpoint
ALTER TABLE "saas_template"."product_engagements" ADD CONSTRAINT "product_engagements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "saas_template"."tenants"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."product_engagements" ADD CONSTRAINT "product_engagements_billing_plan_id_billing_plans_id_fk" FOREIGN KEY ("billing_plan_id") REFERENCES "saas_template"."billing_plans"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "product_engagements_identity_idx" ON "saas_template"."product_engagements" USING btree ("tenant_id","product_key","engagement_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "product_engagements_billing_plan_idx" ON "saas_template"."product_engagements" USING btree ("billing_plan_id");
--> statement-breakpoint
ALTER TABLE "saas_template"."agents" ADD CONSTRAINT "agents_owner_product_check" CHECK ("saas_template"."agents"."owner_product" = 'enterprise-ai');

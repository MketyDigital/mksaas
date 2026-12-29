CREATE TABLE "saas_template"."shared_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"product" varchar(32) NOT NULL,
	"operation" varchar(64) NOT NULL,
	"idempotency_key" varchar(128) NOT NULL,
	"request_sha256" varchar(64) NOT NULL,
	"state" jsonb NOT NULL,
	"delivery_at" timestamp with time zone,
	"lease_until" timestamp with time zone,
	CONSTRAINT "shared_jobs_product_check" CHECK ("saas_template"."shared_jobs"."product" IN ('ai-workspace', 'studio', 'factsport-tv')),
	CONSTRAINT "shared_jobs_digest_check" CHECK ("saas_template"."shared_jobs"."request_sha256" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "saas_template"."shared_jobs" ADD CONSTRAINT "shared_jobs_project_scope_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "saas_template"."projects"("tenant_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "shared_jobs_request_idx" ON "saas_template"."shared_jobs" USING btree ("tenant_id","project_id","product","operation","idempotency_key");
--> statement-breakpoint
CREATE INDEX "shared_jobs_delivery_idx" ON "saas_template"."shared_jobs" USING btree ("delivery_at") WHERE "saas_template"."shared_jobs"."delivery_at" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "shared_jobs_expiry_idx" ON "saas_template"."shared_jobs" USING btree ("lease_until") WHERE "saas_template"."shared_jobs"."lease_until" IS NOT NULL;

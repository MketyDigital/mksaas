CREATE TABLE "saas_template"."studio_large_upload_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "contract_id" uuid NOT NULL,
  "tenant_id" uuid NOT NULL,
  "project_id" uuid NOT NULL,
  "operation_sha256" varchar(64) NOT NULL,
  "manifest_sha256" varchar(64) NOT NULL,
  "manifest" jsonb NOT NULL,
  "byte_length" bigint NOT NULL,
  "status" varchar(16) DEFAULT 'reserved' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "released_at" timestamp with time zone,
  CONSTRAINT "studio_large_upload_size_check" CHECK ("saas_template"."studio_large_upload_sessions"."byte_length" BETWEEN 1 AND 30000000000),
  CONSTRAINT "studio_large_upload_status_check" CHECK ("saas_template"."studio_large_upload_sessions"."status" IN ('reserved', 'released')),
  CONSTRAINT "studio_large_upload_digest_check" CHECK ("saas_template"."studio_large_upload_sessions"."operation_sha256" ~ '^[a-f0-9]{64}$' AND "saas_template"."studio_large_upload_sessions"."manifest_sha256" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "studio_large_upload_release_check" CHECK (("saas_template"."studio_large_upload_sessions"."status" = 'reserved' AND "saas_template"."studio_large_upload_sessions"."released_at" IS NULL) OR ("saas_template"."studio_large_upload_sessions"."status" = 'released' AND "saas_template"."studio_large_upload_sessions"."released_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_large_upload_sessions" ADD CONSTRAINT "studio_large_upload_contract_fk" FOREIGN KEY ("contract_id") REFERENCES "saas_template"."product_contracts"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "studio_large_upload_operation_idx" ON "saas_template"."studio_large_upload_sessions" USING btree ("contract_id","operation_sha256");

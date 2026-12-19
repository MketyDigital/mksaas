CREATE UNIQUE INDEX "projects_tenant_id_idx" ON "saas_template"."projects" USING btree ("tenant_id","id");
--> statement-breakpoint
CREATE TABLE "saas_template"."private_artifact_revisions" (
	"artifact_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"revision_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"product" varchar(32) NOT NULL,
	"idempotency_key" varchar(200) NOT NULL,
	"storage" varchar(32) NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"byte_length" integer NOT NULL,
	"content_type" varchar(127) NOT NULL,
	"ready_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "private_artifact_revisions_product_check" CHECK ("saas_template"."private_artifact_revisions"."product" IN ('ai-workspace', 'studio', 'factsport-tv')),
	CONSTRAINT "private_artifact_revisions_storage_check" CHECK ("saas_template"."private_artifact_revisions"."storage" IN ('azure-blob', 'cloudflare-r2')),
	CONSTRAINT "private_artifact_revisions_digest_check" CHECK ("saas_template"."private_artifact_revisions"."sha256" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "private_artifact_revisions_size_check" CHECK ("saas_template"."private_artifact_revisions"."byte_length" BETWEEN 1 AND 24000000),
	CONSTRAINT "private_artifact_revisions_request_check" CHECK (length(btrim("saas_template"."private_artifact_revisions"."idempotency_key")) > 0)
);
--> statement-breakpoint
ALTER TABLE "saas_template"."private_artifact_revisions" ADD CONSTRAINT "private_artifact_revisions_project_scope_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "saas_template"."projects"("tenant_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "private_artifact_revisions_scope_request_idx" ON "saas_template"."private_artifact_revisions" USING btree ("tenant_id","project_id","product","idempotency_key");

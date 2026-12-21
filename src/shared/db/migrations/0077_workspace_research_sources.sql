ALTER TABLE "saas_template"."workspace_research_quotas" ADD COLUMN "max_stored_files" integer DEFAULT 100 NOT NULL;
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_research_quotas" ADD COLUMN "max_stored_bytes" integer DEFAULT 2000000 NOT NULL;
--> statement-breakpoint
CREATE TABLE "saas_template"."workspace_research_sources" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "project_id" uuid NOT NULL,
  "user_id" text NOT NULL,
  "name" varchar(200) NOT NULL,
  "content" text NOT NULL,
  "source_url" text,
  "fingerprint" varchar(64) NOT NULL,
  "byte_length" integer NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "workspace_research_sources_size_check" CHECK ("saas_template"."workspace_research_sources"."byte_length" BETWEEN 1 AND 16000 AND "saas_template"."workspace_research_sources"."byte_length" = octet_length("saas_template"."workspace_research_sources"."content"))
);
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_research_sources" ADD CONSTRAINT "workspace_research_sources_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "saas_template"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_research_sources" ADD CONSTRAINT "workspace_research_sources_project_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "saas_template"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_research_sources_fingerprint_idx" ON "saas_template"."workspace_research_sources" USING btree ("tenant_id","project_id","user_id","fingerprint");
--> statement-breakpoint
CREATE INDEX "workspace_research_sources_owner_idx" ON "saas_template"."workspace_research_sources" USING btree ("tenant_id","project_id","user_id","created_at");

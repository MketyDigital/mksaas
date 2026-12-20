CREATE TABLE "saas_template"."workspace_github_writes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "project_id" uuid NOT NULL,
  "operation_key" uuid NOT NULL,
  "connection_id" uuid NOT NULL,
  "approved_by" text NOT NULL,
  "proposal_sha256" varchar(64) NOT NULL,
  "branch" varchar(100) NOT NULL,
  "base_sha" varchar(40) NOT NULL,
  "commit_sha" varchar(40),
  "pull_url" text,
  "status" varchar(24) DEFAULT 'claimed' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone,
  CONSTRAINT "workspace_github_writes_status_check" CHECK ("saas_template"."workspace_github_writes"."status" IN ('claimed', 'completed', 'unknown'))
);
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_github_writes" ADD CONSTRAINT "workspace_github_writes_project_fk" FOREIGN KEY ("tenant_id","project_id") REFERENCES "saas_template"."projects"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_github_writes_operation_idx" ON "saas_template"."workspace_github_writes" USING btree ("tenant_id","project_id","operation_key");

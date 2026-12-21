ALTER TABLE "saas_template"."workspace_research_quotas" ADD COLUMN "max_original_files" integer DEFAULT 20 NOT NULL;
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_research_quotas" ADD COLUMN "max_original_bytes" integer DEFAULT 64000000 NOT NULL;
--> statement-breakpoint
CREATE TABLE "saas_template"."workspace_original_files" (
  "artifact_id" uuid PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL,
  "name" varchar(160) NOT NULL,
  "hidden_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saas_template"."workspace_original_files" ADD CONSTRAINT "workspace_original_files_artifact_id_private_artifact_revisions_artifact_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "saas_template"."private_artifact_revisions"("artifact_id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "workspace_original_files_owner_idx" ON "saas_template"."workspace_original_files" USING btree ("user_id","created_at");

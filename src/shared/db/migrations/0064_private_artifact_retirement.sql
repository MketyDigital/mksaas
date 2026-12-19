ALTER TABLE "saas_template"."private_artifact_revisions" ADD COLUMN "retired_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "saas_template"."private_artifact_revisions" ADD COLUMN "retirement_review" jsonb;
--> statement-breakpoint
ALTER TABLE "saas_template"."private_artifact_revisions" ADD COLUMN "storage_delete_accepted_at" timestamp with time zone;

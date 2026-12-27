ALTER TABLE "saas_template"."studio_large_upload_sessions" ADD COLUMN "artifact_id" uuid;
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_large_upload_sessions" ADD COLUMN "sealed_by" varchar(255);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_large_upload_sessions" ADD COLUMN "lease_token" uuid;
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_large_upload_sessions" ADD COLUMN "lease_expires_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_large_upload_sessions" ADD COLUMN "promotion_attempts" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_large_upload_sessions" DROP CONSTRAINT "studio_large_upload_status_check";
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_large_upload_sessions" ADD CONSTRAINT "studio_large_upload_status_check" CHECK ("saas_template"."studio_large_upload_sessions"."status" IN ('reserved', 'sealed', 'promoted', 'released'));
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_large_upload_sessions" DROP CONSTRAINT "studio_large_upload_release_check";
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_large_upload_sessions" ADD CONSTRAINT "studio_large_upload_release_check" CHECK (("saas_template"."studio_large_upload_sessions"."status" IN ('reserved', 'sealed', 'promoted') AND "saas_template"."studio_large_upload_sessions"."released_at" IS NULL) OR ("saas_template"."studio_large_upload_sessions"."status" = 'released' AND "saas_template"."studio_large_upload_sessions"."released_at" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_large_upload_sessions" ADD CONSTRAINT "studio_large_upload_promotion_check" CHECK (("saas_template"."studio_large_upload_sessions"."status" IN ('sealed', 'promoted') AND "saas_template"."studio_large_upload_sessions"."artifact_id" IS NOT NULL AND "saas_template"."studio_large_upload_sessions"."sealed_by" IS NOT NULL) OR ("saas_template"."studio_large_upload_sessions"."status" IN ('reserved', 'released') AND "saas_template"."studio_large_upload_sessions"."artifact_id" IS NULL AND "saas_template"."studio_large_upload_sessions"."sealed_by" IS NULL));
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_large_upload_sessions" ADD CONSTRAINT "studio_large_upload_lease_check" CHECK (("saas_template"."studio_large_upload_sessions"."lease_token" IS NULL AND "saas_template"."studio_large_upload_sessions"."lease_expires_at" IS NULL) OR ("saas_template"."studio_large_upload_sessions"."status" = 'sealed' AND "saas_template"."studio_large_upload_sessions"."lease_token" IS NOT NULL AND "saas_template"."studio_large_upload_sessions"."lease_expires_at" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_large_upload_sessions" ADD CONSTRAINT "studio_large_upload_attempts_check" CHECK ("saas_template"."studio_large_upload_sessions"."promotion_attempts" BETWEEN 0 AND 3);
--> statement-breakpoint
ALTER TABLE "saas_template"."private_artifact_revisions" DROP CONSTRAINT "private_artifact_revisions_size_check";
--> statement-breakpoint
ALTER TABLE "saas_template"."private_artifact_revisions" ADD CONSTRAINT "private_artifact_revisions_size_check" CHECK ("saas_template"."private_artifact_revisions"."byte_length" BETWEEN 1 AND 24000000 OR ("saas_template"."private_artifact_revisions"."byte_length" BETWEEN 24000001 AND 96000000 AND "saas_template"."private_artifact_revisions"."product" = 'studio' AND "saas_template"."private_artifact_revisions"."storage" = 'azure-blob' AND "saas_template"."private_artifact_revisions"."content_type" = 'video/mp4' AND "saas_template"."private_artifact_revisions"."idempotency_key" ~ '^client-upload:studio-[a-f0-9-]{36}-[a-f0-9]{64}-[a-f0-9]{64}$') OR ("saas_template"."private_artifact_revisions"."byte_length" BETWEEN 1 AND 30000000000 AND "saas_template"."private_artifact_revisions"."product" = 'studio' AND "saas_template"."private_artifact_revisions"."storage" = 'azure-blob' AND "saas_template"."private_artifact_revisions"."content_type" = 'video/mp4' AND "saas_template"."private_artifact_revisions"."idempotency_key" ~ '^client-upload:studio-[a-f0-9-]{36}-[a-f0-9]{64}-[a-f0-9]{64}-direct$'));

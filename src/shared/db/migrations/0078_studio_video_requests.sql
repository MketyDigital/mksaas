CREATE TABLE "saas_template"."studio_video_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "contract_id" uuid NOT NULL,
  "project_id" uuid NOT NULL,
  "requested_by" text NOT NULL,
  "operation_key" uuid NOT NULL,
  "terms_sha256" varchar(64) NOT NULL,
  "request" jsonb NOT NULL,
  "status" varchar(16) DEFAULT 'submitted' NOT NULL,
  "job_id" uuid,
  "reviewed_by" text,
  "review_evidence_ref" varchar(160),
  "reviewed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "studio_video_requests_status_check" CHECK (("saas_template"."studio_video_requests"."status" = 'submitted' AND "saas_template"."studio_video_requests"."job_id" IS NULL AND "saas_template"."studio_video_requests"."reviewed_at" IS NULL) OR ("saas_template"."studio_video_requests"."status" = 'rejected' AND "saas_template"."studio_video_requests"."job_id" IS NULL AND "saas_template"."studio_video_requests"."reviewed_at" IS NOT NULL) OR ("saas_template"."studio_video_requests"."status" = 'queued' AND "saas_template"."studio_video_requests"."job_id" IS NOT NULL AND "saas_template"."studio_video_requests"."reviewed_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_video_requests" ADD CONSTRAINT "studio_video_requests_contract_id_product_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "saas_template"."product_contracts"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_video_requests" ADD CONSTRAINT "studio_video_requests_job_id_shared_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "saas_template"."shared_jobs"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "studio_video_requests_operation_idx" ON "saas_template"."studio_video_requests" USING btree ("contract_id","requested_by","operation_key");
--> statement-breakpoint
CREATE INDEX "studio_video_requests_status_idx" ON "saas_template"."studio_video_requests" USING btree ("status","created_at");

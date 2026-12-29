CREATE TABLE "saas_template"."studio_media_jobs" (
  "job_id" uuid PRIMARY KEY NOT NULL,
  "contract_id" uuid NOT NULL,
  "kind" varchar(40) NOT NULL,
  "plan_sha256" varchar(64) NOT NULL,
  "plan" jsonb NOT NULL,
  "result" jsonb,
  "cancel_requested_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_media_jobs" ADD CONSTRAINT "studio_media_jobs_job_id_shared_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "saas_template"."shared_jobs"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_media_jobs" ADD CONSTRAINT "studio_media_jobs_contract_id_product_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "saas_template"."product_contracts"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "saas_template"."studio_media_policies" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "contract_id" uuid NOT NULL,
  "project_id" uuid NOT NULL,
  "kind" varchar(40) NOT NULL,
  "rate_version" varchar(80) NOT NULL,
  "policy" jsonb NOT NULL,
  "evidence_ref" varchar(160) NOT NULL,
  "approved_by" varchar(200) NOT NULL,
  "enabled" boolean DEFAULT false NOT NULL,
  "changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_media_policies" ADD CONSTRAINT "studio_media_policies_contract_id_product_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "saas_template"."product_contracts"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "saas_template"."studio_media_meter_evidence" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "contract_id" uuid NOT NULL,
  "request_key" varchar(160) NOT NULL,
  "receipt" jsonb NOT NULL,
  "evidence_ref" varchar(160) NOT NULL,
  "reviewed_by" varchar(200) NOT NULL,
  "reviewed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "saas_template"."studio_media_meter_evidence" ADD CONSTRAINT "studio_media_meter_evidence_contract_id_product_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "saas_template"."product_contracts"("id") ON DELETE restrict ON UPDATE no action;
